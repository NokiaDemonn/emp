mod daemon;
#[cfg(target_os = "macos")]
mod devices;
#[cfg(target_os = "macos")]
mod links;
#[cfg(target_os = "macos")]
mod preview;
#[cfg(target_os = "macos")]
mod speech;

/// Keep a titled, resizable NSWindow for native zoom, tiling and full screen.
/// The workspace draws its controls vertically in the left rail.
#[cfg(target_os = "macos")]
fn configure_frame(app: &tauri::App) -> tauri::Result<()> {
    use objc2_app_kit::{NSWindow, NSWindowButton, NSTitlebarSeparatorStyle};
    use tauri::Manager;

    let window = app.get_webview_window("main").expect("configured main window");
    // SAFETY: setup runs on the main thread. Tauri owns this NSWindow for the
    // duration of the call and the borrow never escapes setup.
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    native.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
    for kind in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        if let Some(button) = native.standardWindowButton(kind) {
            button.setHidden(true);
        }
    }
    Ok(())
}

/// Daemon discovery for the window: `{ wsUrl, token }`, starting empd via launchd if needed.
/// Runs off the main thread (it may wait for the daemon to come up).
#[tauri::command]
async fn emp_connect() -> Result<daemon::ConnectInfo, String> {
    tauri::async_runtime::spawn_blocking(daemon::connect).await.map_err(|e| e.to_string())?
}

/// Use this bundle's stateless empd even if an older login item still owns active chats.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn review_prompt(params: serde_json::Value) -> Result<serde_json::Value, String> {
    text_request("review-prompt", params).await
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn suggest_note(webview: tauri::Webview, params: serde_json::Value) -> Result<serde_json::Value, String> {
    if webview.label() != "main" {
        return Err("Only the main EMP window can request a draft.".into());
    }
    let response = text_request("suggest-note", params).await
        .map_err(|_| "Couldn’t reach Suki. Reopen EMP and try again.")?;
    // The helper returns a controlled error string rather than including the draft
    // or provider diagnostics in a log or an error message.
    serde_json::from_value::<Result<serde_json::Value, String>>(response)
        .map_err(|_| "Suki returned an invalid draft.")?
}

#[cfg(target_os = "macos")]
async fn text_request(action: &'static str, params: serde_json::Value) -> Result<serde_json::Value, String> {
    use std::{io::Write, process::{Command, Stdio}, sync::OnceLock};
    static PATH: OnceLock<String> = OnceLock::new();
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|_| "Can't locate EMP.app.")?;
        let mut child = Command::new(exe.with_file_name("empd"))
            .arg(action)
            .env("PATH", PATH.get_or_init(daemon::login_path))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().map_err(|_| "Couldn't start Prompt Coach.")?;
        let input = params.to_string();
        let sent = child.stdin.take().is_some_and(|mut pipe| pipe.write_all(input.as_bytes()).is_ok());
        let out = child.wait_with_output().map_err(|_| "Review failed.")?;
        if !sent || !out.status.success() {
            return Err("Review unavailable.".into());
        }
        serde_json::from_slice(&out.stdout).map_err(|_| "Invalid review.".into())
    }).await.map_err(|_| "Review failed.")?
}

/// The IPC header contains a suggested filename only. The user chooses the destination.
#[cfg(target_os = "macos")]
#[tauri::command]
fn export_file(request: tauri::ipc::Request<'_>) -> Result<bool, String> {
    use std::ffi::{CString, c_char, c_int};
    unsafe extern "C" {
        fn emp_save_file(name: *const c_char, bytes: *const u8, len: usize) -> c_int;
    }

    let name = request.headers().get("x-emp-filename")
        .and_then(|h| h.to_str().ok())
        .filter(|name| name.len() <= 1024)
        .and_then(|name| CString::new(name).ok())
        .ok_or("Missing export name.")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Invalid export.".into());
    };
    if bytes.is_empty() || bytes.len() > 70 * 1024 * 1024 {
        return Err("Invalid export size.".into());
    }
    // SAFETY: both buffers live through this synchronous call. The bridge copies the
    // bytes into NSData and never retains the caller's pointers.
    match unsafe { emp_save_file(name.as_ptr(), bytes.as_ptr(), bytes.len()) } {
        1 => Ok(true),
        0 => Ok(false),
        _ => Err("Could not save the file.".into()),
    }
}

pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());
    #[cfg(target_os = "macos")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            emp_connect,
            devices::emp_computers,
            devices::emp_view_screen,
            review_prompt,
            suggest_note,
            export_file,
            links::open_file,
            preview::start_preview,
            preview::control_preview,
            preview::capture_preview,
            preview::pick_preview_file,
            preview::read_preview_image,
            links::open_web_url,
            speech::start_dictation,
            speech::stop_dictation,
        ])
        .on_page_load(|webview, _| {
            speech::cancel_all();
            preview::reset(webview);
        });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![emp_connect]);
    builder
        .setup(|_app| {
            #[cfg(target_os = "macos")]
            configure_frame(_app)?;

            // Keep the login item pointing at this installed copy; never blocks the window.
            std::thread::spawn(|| {
                if let Err(e) = daemon::install_login_item() {
                    eprintln!("EMP: login item: {e}");
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running EMP");
}
