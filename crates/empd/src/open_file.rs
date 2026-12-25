//! Local file links from the desktop host. Only an explicit click calls this
//! command. Neither a web view navigation nor a paired device can invoke it.
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, ensure};

fn resolve(path: &str) -> Result<PathBuf> {
    ensure!(!path.chars().any(char::is_control), "Invalid file path.");
    let local = if let Some(rest) = path.strip_prefix("~/") {
        ensure!(!rest.starts_with('/'), "Invalid home path.");
        emp_core::paths::home_dir().join(rest)
    } else {
        ensure!(
            path.starts_with('/') && !path.starts_with("//"),
            "Expected a local file path."
        );
        PathBuf::from(path)
    };
    local.canonicalize().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            anyhow::anyhow!("File not found. It may have moved or been deleted.")
        }
        _ => anyhow::anyhow!("EMP couldn't access this file. Check its permissions."),
    })
}

// Agent-supplied links can hide the target behind any label. Decide using the
// resolved file, never a symlink's name. Reveal everything else, including
// apps, scripts, executable files and unknown formats, without launching it.
fn can_open(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else {
        return false;
    };
    if !meta.is_file() || meta.permissions().mode() & 0o111 != 0 {
        return false;
    }
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    const DOCUMENTS: &[&str] = &[
        "png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "bmp", "tif", "tiff", "svg", "ico",
        "mp4", "mov", "m4v", "webm", "mkv", "avi", "mp3", "wav", "m4a", "aiff", "flac", "ogg",
        "pdf", "txt", "md", "rtf", "csv", "tsv", "json", "html", "htm", "doc", "docx", "xlsx",
        "pptx", "pages", "numbers", "key", "zip", "psd", "ai", "blend", "glb", "gltf", "usdz",
        "aep", "prproj", "fig", "sketch", "rbxl", "rbxlx",
    ];
    DOCUMENTS.contains(&ext.as_str())
}

/// Only the native preview process can ask for a local file. No new network RPC.
/// A clicked file isn't a grant to browse the containing directory. Static websites
/// may load only presentation assets, under their own folder, with no links out.
pub fn preview(path: &str, asset: Option<&str>) -> Result<PathBuf> {
    use std::path::Component;
    let file = resolve(path)?;
    let extension = |p: &Path| {
        p.extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    let ext = extension(&file);
    let image = |s: &str| {
        matches!(
            s,
            "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "avif"
                | "heic"
                | "bmp"
                | "tiff"
                | "tif"
                | "gif"
                | "ico"
                | "svg"
        )
    };
    let html = matches!(ext.as_str(), "htm" | "html");
    let text = matches!(ext.as_str(), "txt" | "md" | "csv" | "tsv" | "json");
    let media = matches!(
        ext.as_str(),
        "mp4" | "mov" | "m4v" | "webm" | "mp3" | "wav" | "m4a" | "aiff" | "flac" | "ogg"
    );
    ensure!(
        can_open(&file)
            && extension(Path::new(path)) == ext
            && (html || text || image(&ext) || media || ext == "pdf"),
        "This file can’t be previewed in EMP."
    );
    ensure!(
        !file
            .components()
            .any(|c| c.as_os_str().as_encoded_bytes().starts_with(b".")),
        "Hidden files can’t be previewed."
    );
    if html || text || ext == "svg" {
        ensure!(
            file.metadata()?.len() <= 32 * 1024 * 1024,
            "This document is too large to preview."
        );
    }
    let Some(asset) = asset else { return Ok(file) };
    let root = file
        .parent()
        .ok_or_else(|| anyhow::anyhow!("Missing project folder."))?;
    let home = emp_core::paths::home_dir();
    // An HTML download beside personal files must not turn those files into website resources.
    ensure!(
        html && root.parent().is_some()
            && root != home
            && !["Downloads", "Desktop", "Documents", "Pictures", "Library"]
                .iter()
                .any(|folder| root == home.join(folder)),
        "Use a dedicated website folder."
    );
    let rel = Path::new(asset);
    let resource = extension(rel);
    ensure!(
        image(&resource)
            || matches!(
                resource.as_str(),
                "css" | "js" | "mjs" | "woff" | "woff2" | "ttf" | "otf" | "wasm"
            ),
        "Not a website asset."
    );
    ensure!(asset.len() <= 4096 && !asset.contains('\\') && !asset.chars().any(char::is_control)
        && rel.components().all(|part| matches!(part, Component::Normal(name) if !name.as_encoded_bytes().starts_with(b"."))),
        "Invalid website asset path.");
    let candidate = root.join(rel);
    let actual = candidate.canonicalize()?;
    let meta = actual.metadata()?;
    ensure!(
        actual == candidate
            && actual.starts_with(root)
            && meta.is_file()
            && meta.permissions().mode() & 0o111 == 0
            && meta.len() <= 32 * 1024 * 1024,
        "Invalid website asset."
    );
    Ok(actual)
}

fn open_command(path: &Path, reveal: bool) -> Command {
    let mut cmd = Command::new("/usr/bin/open");
    if reveal || !can_open(path) {
        cmd.arg("-R");
    }
    cmd.arg(path);
    cmd
}

pub fn open(path: &str, reveal: bool) -> Result<()> {
    let path = resolve(path)?;
    let output = open_command(&path, reveal)
        .output()
        .context("Couldn't contact Finder.")?;
    ensure!(
        output.status.success(),
        "macOS couldn't open this file. Try ⌘-click to show it in Finder."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn local_documents_are_one_literal_argument() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "Suki Red - Cover.png",
            "Silent (2).MP4",
            "Project & Files.zip",
        ] {
            let p = dir.path().join(name);
            fs::write(&p, "").unwrap();
            let path = resolve(p.to_str().unwrap()).unwrap();
            let cmd = open_command(&path, false);
            assert_eq!(cmd.get_program(), "/usr/bin/open");
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), [path.as_os_str()]);
            assert_eq!(open_command(&path, true).get_args().next().unwrap(), "-R");
        }
    }

    #[test]
    fn reveal_apps_executables_and_disguised_links() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("Tool.app");
        fs::create_dir(&app).unwrap();
        let script = dir.path().join("Script.command");
        fs::write(&script, "").unwrap();
        let alias = dir.path().join("Image.png");
        std::os::unix::fs::symlink(&script, &alias).unwrap();
        let executable = dir.path().join("File.pdf");
        fs::write(&executable, "").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        for p in [app, script, alias, executable] {
            let path = resolve(p.to_str().unwrap()).unwrap();
            assert_eq!(open_command(&path, false).get_args().next().unwrap(), "-R");
        }
    }

    #[test]
    fn previews_documents_and_only_static_resources_from_their_own_folder() {
        let dir = tempfile::Builder::new()
            .prefix("emp-view-")
            .tempdir()
            .unwrap();
        let root = dir.path().join("site");
        fs::create_dir_all(root.join("styles")).unwrap();
        let file = root.join("hello world.HTML");
        fs::write(&file, "<p>Hi</p>").unwrap();
        let html = file.to_str().unwrap();
        let css = root.join("styles/app.css");
        fs::write(&css, "p{}").unwrap();
        fs::write(root.join("prefs.json"), "{}").unwrap();
        let outside = dir.path().join("elsewhere.js");
        fs::write(&outside, "").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link.js")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link.html")).unwrap();
        assert_eq!(preview(html, None).unwrap(), file.canonicalize().unwrap());
        assert_eq!(
            preview(html, Some("styles/app.css")).unwrap(),
            css.canonicalize().unwrap()
        );
        for a in [
            "../elsewhere.js",
            "link.js",
            "prefs.json",
            "hello world.HTML",
            "/outside.js",
            "styles/.env",
            ".ssh/hidden.css",
        ] {
            assert!(preview(html, Some(a)).is_err(), "{a}");
        }
        assert!(preview(root.join("link.html").to_str().unwrap(), None).is_err());
        assert!(preview(css.to_str().unwrap(), None).is_err());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(preview(html, None).is_err());
    }

    #[test]
    fn reject_nonlocal_paths_and_report_missing_files() {
        for s in [
            "",
            "--args",
            "file://remote/a",
            "javascript:alert(1)",
            "//host/path",
            "~//etc",
            "/a\nb",
        ] {
            assert!(resolve(s).is_err());
        }
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("gone.png");
        assert!(
            resolve(missing.to_str().unwrap())
                .unwrap_err()
                .to_string()
                .contains("File not found")
        );
        assert_eq!(
            resolve("~/").unwrap(),
            emp_core::paths::home_dir().canonicalize().unwrap()
        );
    }
}
