use std::{env, path::PathBuf, process::Command};

fn tool(name: &str, args: &[&str]) -> String {
    let result = Command::new(name)
        .args(args)
        .output()
        .expect("macOS build tool");
    assert!(
        result.status.success(),
        "{name}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    String::from_utf8(result.stdout).unwrap().trim().to_owned()
}

// SpeechAnalyzer is Swift-only. Keep the Objective-C recognizer on older SDKs
// and use the same deployment target for both parts of the microphone bridge.
fn continuous_speech(build: &mut cc::Build) {
    println!("cargo:rerun-if-env-changed=SDKROOT");
    println!("cargo:rerun-if-changed=src/ContinuousSpeech.swift");
    let sdk = tool("xcrun", &["--show-sdk-path"]);
    let version = tool(
        "plutil",
        &[
            "-extract",
            "Version",
            "raw",
            "-o",
            "-",
            &format!("{sdk}/SDKSettings.json"),
        ],
    );
    if version.split('.').next().unwrap().parse::<u32>().unwrap() < 26 {
        return;
    }

    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = out.join("ContinuousSpeech.o");
    let compiler = PathBuf::from(tool("xcrun", &["--find", "swiftc"]));
    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap();
    let arch = if arch == "aarch64" { "arm64" } else { &arch };
    let status = Command::new(&compiler)
        .args(["-sdk", &sdk, "-target", &format!("{arch}-apple-macosx13.0")])
        .args([
            "-O",
            "-parse-as-library",
            "-module-name",
            "EMPContinuousSpeech",
        ])
        .arg("-emit-objc-header-path")
        .arg(out.join("ContinuousSpeech-Swift.h"))
        .args(["-emit-object", "src/ContinuousSpeech.swift", "-o"])
        .arg(&object)
        .status()
        .expect("compile ContinuousSpeech.swift");
    assert!(
        status.success(),
        "could not build continuous on-device speech"
    );
    build
        .define("EMP_SPEECH_ANALYZER", None)
        .include(out)
        .object(object);
    // Rust links the release executable with -nodefaultlibs. Objective-C's
    // @available check needs the platform version helper from Clang's runtime.
    let runtime = tool("xcrun", &["clang", "-print-file-name=libclang_rt.osx.a"]);
    println!("cargo:rustc-link-arg={runtime}");
    let swift = compiler.parent().unwrap().join("../lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", swift.display());
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/dictation.m");
        println!("cargo:rerun-if-changed=src/export.m");
        println!("cargo:rerun-if-changed=src/preview.m");
        println!("cargo:rerun-if-changed=Info.plist");
        let mut build = cc::Build::new();
        continuous_speech(&mut build);
        build
            .file("src/dictation.m")
            .file("src/export.m")
            .file("src/preview.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("emp_dictation");
        for framework in ["Speech", "AVFoundation", "AVFAudio", "AppKit", "WebKit", "UniformTypeIdentifiers"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
