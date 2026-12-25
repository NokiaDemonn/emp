//! Commands owned by the main window only. The preview WKWebView is not a Tauri webview.
use block2::{Block, RcBlock};
use serde::Deserialize;
use std::ffi::{CStr, CString, c_char, c_void};
use tauri::{Webview, ipc::Channel};
use tokio::sync::{oneshot, watch};

type Report = Block<dyn Fn(*const c_char)>;
type Capture = Block<dyn Fn(*const u8, usize)>;

unsafe extern "C" {
    fn emp_preview_start(
        parent: *mut c_void,
        id: u32,
        source: *const c_char,
        file: bool,
        report: &Report,
    );
    fn emp_preview_control(
        parent: *mut c_void,
        id: u32,
        action: *const c_char,
        bounds: *const c_char,
    );
    fn emp_preview_pick(parent: *mut c_void, completion: &Report);
    fn emp_preview_capture(parent: *mut c_void, id: u32, completion: &Capture);
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub(crate) enum Target {
    Web(tauri::Url),
    File(String),
}

fn check(webview: &Webview, id: u32) -> Result<(), String> {
    if webview.label() != "main" || id == 0 {
        return Err("Unavailable viewer.".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn start_preview(
    webview: Webview,
    id: u32,
    target: Target,
    events: Channel<serde_json::Value>,
) -> Result<(), String> {
    check(&webview, id)?;
    let (source, file) = match target {
        Target::Web(url)
            if matches!(url.scheme(), "http" | "https")
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            (url.to_string(), false)
        }
        Target::File(path) if path.starts_with('/') || path.starts_with("~/") => (path, true),
        _ => return Err("Unsupported preview.".into()),
    };
    if source.len() > 16384 || source.chars().any(char::is_control) {
        return Err("Invalid address.".into());
    }
    let source = CString::new(source).map_err(|_| "Invalid address.")?;
    // with_webview holds Wry's window lock. Sending or dropping a Tauri Channel
    // evaluates JavaScript and would try to take that same lock synchronously.
    // Keep only the latest state when a page changes its title or URL rapidly.
    let (tx, mut rx) = watch::channel(None::<serde_json::Value>);
    tauri::async_runtime::spawn(async move {
        while rx.changed().await.is_ok() {
            let status = rx.borrow_and_update().clone();
            if let Some(status) = status
                && events.send(status).is_err()
            {
                break;
            }
        }
    });
    webview
        .with_webview(move |w| {
            let report = RcBlock::new(move |json: *const c_char| {
                // SAFETY: preview.m supplies a non-null UTF-8 string for the duration of the call.
                let bytes = unsafe { CStr::from_ptr(json) }.to_bytes();
                if let Ok(status) = serde_json::from_slice(bytes) {
                    tx.send_replace(Some(status));
                }
            });
            // SAFETY: the window owns the parent, and ARC copies the block and string on the main thread.
            unsafe { emp_preview_start(w.inner(), id, source.as_ptr(), file, &report) }
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn control_preview(
    webview: Webview,
    id: u32,
    action: String,
    bounds: Option<serde_json::Value>,
) -> Result<(), String> {
    check(&webview, id)?;
    if !matches!(
        action.as_str(),
        "place" | "hide" | "reload" | "close" | "back" | "forward"
    ) {
        return Err("Unknown preview control.".into());
    }
    let action = CString::new(action).map_err(|_| "Invalid action.")?;
    let bounds =
        CString::new(bounds.unwrap_or_default().to_string()).map_err(|_| "Invalid bounds.")?;
    webview
        .with_webview(move |w| {
            // SAFETY: both buffers remain live through this synchronous main-thread call.
            unsafe { emp_preview_control(w.inner(), id, action.as_ptr(), bounds.as_ptr()) }
        })
        .map_err(|e| e.to_string())
}

pub(crate) fn reset(webview: &Webview) {
    let _ = webview.with_webview(|w| {
        // SAFETY: id 0 is reserved for teardown when the parent page reloads.
        unsafe { emp_preview_control(w.inner(), 0, c"close".as_ptr(), c"null".as_ptr()) }
    });
}

// This command has no equivalent on the network. The bundled empd validates
// the resolved file, checks the extension again and bounds the read to 32 MiB.
#[tauri::command]
pub(crate) async fn read_preview_image(
    webview: Webview,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    check(&webview, 1)?;
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if path.len() > 16384
        || !matches!(
            ext.as_str(),
            "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "avif"
                | "heic"
                | "bmp"
                | "tif"
                | "tiff"
                | "gif"
                | "ico"
                | "svg"
        )
    {
        return Err("Expected an image.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|_| "Can't locate EMP.app.")?;
        let out = std::process::Command::new(exe.with_file_name("empd"))
            .args(["preview-file", "--contents", "--", &path])
            .output()
            .map_err(|_| "Couldn't start the image viewer.")?;
        if !out.status.success() || out.stdout.is_empty() {
            return Err("Unavailable image.".into());
        }
        Ok(tauri::ipc::Response::new(out.stdout))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn pick_preview_file(webview: Webview) -> Result<Option<String>, String> {
    check(&webview, 1)?;
    let (tx, rx) = oneshot::channel();
    webview
        .with_webview(move |w| {
            let tx = std::cell::Cell::new(Some(tx));
            let done = RcBlock::new(move |path: *const c_char| {
                // SAFETY: a null path means cancel. Copy the selected URL before the panel releases it.
                let value = (!path.is_null()).then(|| {
                    unsafe { CStr::from_ptr(path) }
                        .to_string_lossy()
                        .into_owned()
                });
                if let Some(tx) = tx.take() {
                    let _ = tx.send(value);
                }
            });
            // SAFETY: the panel retains the completion block until dismissed.
            unsafe { emp_preview_pick(w.inner(), &done) };
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "File picker closed.".into())
}

#[tauri::command]
pub(crate) async fn capture_preview(
    webview: Webview,
    id: u32,
) -> Result<tauri::ipc::Response, String> {
    check(&webview, id)?;
    let (tx, rx) = oneshot::channel();
    webview
        .with_webview(move |w| {
            let tx = std::cell::Cell::new(Some(tx));
            let done = RcBlock::new(move |bytes: *const u8, len: usize| {
                let Some(tx) = tx.take() else { return };
                if !bytes.is_null() && (1..=20 * 1024 * 1024).contains(&len) {
                    // SAFETY: NSData owns these bytes until this callback returns.
                    let _ = tx.send(unsafe { std::slice::from_raw_parts(bytes, len) }.to_vec());
                }
            });
            // SAFETY: the completion block is retained by WebKit while the capture runs.
            unsafe { emp_preview_capture(w.inner(), id, &done) };
        })
        .map_err(|e| e.to_string())?;
    let bytes = tokio::time::timeout(std::time::Duration::from_secs(10), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or("No snapshot available.")?;
    Ok(tauri::ipc::Response::new(bytes))
}
