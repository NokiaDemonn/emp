use std::process::Command;

/// Keep file authority in empd. Use the bundled one-shot command so this only
/// works on the Mac that received the click, never via the phone connection.
#[tauri::command]
pub async fn open_file(path: String, reveal: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|_| "Can't locate EMP.app.")?;
        let mut cmd = Command::new(exe.with_file_name("empd"));
        cmd.arg("open-file");
        if reveal {
            cmd.arg("--reveal");
        }
        let out = cmd
            .arg("--")
            .arg(path)
            .output()
            .map_err(|_| "Couldn't start the file opener.")?;
        if out.status.success() {
            return Ok(());
        }
        let err = String::from_utf8_lossy(&out.stderr);
        Err(err.trim().trim_start_matches("Error: ").to_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// WKWebView doesn't provide a browser tab for a link's new-window request.
#[tauri::command]
pub async fn open_web_url(url: tauri::Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
        return false;
    }
    tauri::async_runtime::spawn_blocking(move || {
        Command::new("/usr/bin/open")
            .arg(url.as_str())
            .output()
            .is_ok_and(|out| out.status.success())
    })
    .await
    .unwrap_or(false)
}
