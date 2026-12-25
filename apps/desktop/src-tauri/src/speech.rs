// Each native session owns a copy of its callback, and thus just its own WebView channel.
use block2::{Block, RcBlock};
use std::ffi::{CStr, c_char};
use tauri::ipc::Channel;

type Report = Block<dyn Fn(*const c_char, *const c_char)>;

unsafe extern "C" {
    fn emp_speech_start(id: u32, report: &Report);
    fn emp_speech_stop(id: u32, cancel: bool);
}

#[derive(serde::Serialize)]
pub(crate) struct SpeechUpdate {
    kind: String,
    text: String,
}

#[tauri::command]
pub(crate) fn start_dictation(id: u32, events: Channel<SpeechUpdate>) {
    let report = RcBlock::new(move |kind: *const c_char, text: *const c_char| {
        // SAFETY: dictation.m supplies non-null UTF-8 strings valid throughout this call.
        let update = unsafe {
            SpeechUpdate {
                kind: CStr::from_ptr(kind).to_string_lossy().into_owned(),
                text: CStr::from_ptr(text).to_string_lossy().into_owned(),
            }
        };
        if events.send(update).is_err() {
            stop_dictation(id, true);
        }
    });
    // SAFETY: ARC copies the block before returning. The captures are owned.
    unsafe { emp_speech_start(id, &report) };
}

#[tauri::command]
pub(crate) fn stop_dictation(id: u32, cancel: bool) {
    // SAFETY: scalar arguments only. Native state is confined to the main queue.
    unsafe { emp_speech_stop(id, cancel) };
}

pub(crate) fn cancel_all() {
    stop_dictation(0, true);
}
