//! ConPTY with one kill-on-close job per terminal. CreateProcess attaches the child to
//! the job before it runs, so even a command that immediately forks is accounted for.

use std::ffi::OsStr;
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};

use anyhow::{Context, Result, ensure};
use portable_pty::CommandBuilder;
use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0};
use windows_sys::Win32::System::Console::{COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE,
    InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
    PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject,
};

fn checked(ok: i32) -> io::Result<()> {
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

fn checked_hresult(result: i32) -> Result<()> {
    ensure!(result >= 0, "ConPTY failed with HRESULT {:#010x}", result as u32);
    Ok(())
}

fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut reader, mut writer) = (null_mut(), null_mut());
    // SAFETY: outputs are valid and the resulting pipe handles are owned and non-inheritable.
    unsafe {
        checked(CreatePipe(&mut reader, &mut writer, null(), 0))?;
        Ok((OwnedHandle::from_raw_handle(reader), OwnedHandle::from_raw_handle(writer)))
    }
}

struct Console(HPCON);

impl Drop for Console {
    fn drop(&mut self) {
        // SAFETY: this is the sole owner of the pseudoconsole handle.
        unsafe { ClosePseudoConsole(self.0) }
    }
}

pub(super) struct Pty {
    console: Console,
    job: OwnedHandle,
}

impl Pty {
    pub(super) fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        // SAFETY: the caller holds the PTY mutex and the console is live.
        checked_hresult(unsafe { ResizePseudoConsole(self.console.0, size(cols, rows)) })
    }

    pub(super) fn terminate(&self) -> io::Result<()> {
        // SAFETY: the job is privately owned and contains only this terminal's process tree.
        checked(unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) })
    }
}

pub(super) struct Process {
    handle: OwnedHandle,
    pub(super) pid: u32,
}

impl Process {
    pub(super) fn wait(&self) -> io::Result<i32> {
        let mut code = 0;
        // SAFETY: handle stays owned throughout the wait and the output pointer is valid.
        unsafe {
            if WaitForSingleObject(self.handle.as_raw_handle(), INFINITE) != WAIT_OBJECT_0 {
                return Err(io::Error::last_os_error());
            }
            checked(GetExitCodeProcess(self.handle.as_raw_handle(), &mut code))?;
        }
        Ok(code as i32)
    }
}

struct Attributes(Vec<usize>);

impl Attributes {
    fn new() -> io::Result<Self> {
        let mut bytes = 0;
        // SAFETY: the first call with a null list asks for the required allocation.
        unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes) };
        if bytes == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        // SAFETY: storage is aligned and at least bytes long.
        unsafe { checked(InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 2, 0, &mut bytes))? };
        Ok(Self(storage))
    }

    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: the list was initialized and its storage remains live.
        unsafe { DeleteProcThreadAttributeList(self.ptr()) }
    }
}

fn size(cols: u16, rows: u16) -> COORD {
    COORD { X: cols as i16, Y: rows as i16 }
}

fn wide(s: &OsStr) -> Result<Vec<u16>> {
    let mut out: Vec<_> = s.encode_wide().collect();
    ensure!(!out.contains(&0), "Windows process arguments, paths and environment cannot contain NUL");
    out.push(0);
    Ok(out)
}

// Quote an argv element using the Windows C runtime's backslash and double quote rules.
fn append_argument(out: &mut Vec<u16>, arg: &OsStr) -> Result<()> {
    const QUOTE: u16 = b'"' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    let arg = wide(arg)?;
    let arg = &arg[..arg.len() - 1];
    if !arg.is_empty() && !arg.iter().any(|&ch| matches!(ch, 9..=13 | 32 | QUOTE)) {
        out.extend(arg);
        return Ok(());
    }
    out.push(QUOTE);
    let mut backslashes = 0;
    for &ch in arg {
        if ch == BACKSLASH {
            backslashes += 1;
        } else {
            let count = if ch == QUOTE { 2 * backslashes + 1 } else { backslashes };
            out.extend(std::iter::repeat_n(BACKSLASH, count));
            out.push(ch);
            backslashes = 0;
        }
    }
    out.extend(std::iter::repeat_n(BACKSLASH, 2 * backslashes));
    out.push(QUOTE);
    Ok(())
}

pub(super) fn spawn(command: &CommandBuilder, cols: u16, rows: u16) -> Result<(Pty, Process, File, File)> {
    let argv = command.get_argv();
    let program = wide(&argv[0])?;
    let cwd = wide(command.get_cwd().context("missing terminal working directory")?)?;
    let mut line = Vec::new();
    for (i, arg) in argv.iter().enumerate() {
        if i != 0 {
            line.push(b' ' as u16);
        }
        append_argument(&mut line, arg)?;
    }
    line.push(0);
    let mut env = Vec::new();
    for (key, value) in command.iter_full_env_as_str() {
        ensure!(!key.contains('='), "Windows environment name cannot contain '='");
        env.extend(wide(OsStr::new(&format!("{key}={value}")))?);
    }
    env.push(0);

    let (input, writer) = pipe()?;
    let (reader, output) = pipe()?;
    let mut console = 0;
    // SAFETY: the pipe handles and output pointer remain valid through CreatePseudoConsole.
    checked_hresult(unsafe { CreatePseudoConsole(size(cols, rows), input.as_raw_handle(), output.as_raw_handle(), 0, &mut console) })?;
    let console = Console(console);
    drop((input, output));

    // SAFETY: null arguments create an unnamed, non-inheritable job.
    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error()).context("create terminal job");
    }
    // SAFETY: CreateJobObjectW returned a new owned handle.
    let job = unsafe { OwnedHandle::from_raw_handle(job) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the job handle and correctly sized, initialized job limit buffer are valid.
    unsafe {
        checked(SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ))
        .context("set terminal job limits")?;
    }
    let handles: [HANDLE; 1] = [job.as_raw_handle()];
    let mut attrs = Attributes::new()?;
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of_val(&startup) as u32;
    // Do not let a daemon's redirected standard streams override the pseudoconsole.
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
    startup.lpAttributeList = attrs.ptr();
    let mut proc = PROCESS_INFORMATION::default();
    // SAFETY: Win32 expects the pseudoconsole value itself and a pointer to a live job handle
    // array. All buffers and handles remain valid through CreateProcessW.
    unsafe {
        checked(UpdateProcThreadAttribute(
            attrs.ptr(),
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            console.0 as _,
            size_of::<HPCON>(),
            null_mut(),
            null(),
        ))
        .context("attach pseudoconsole")?;
        checked(UpdateProcThreadAttribute(
            attrs.ptr(),
            0,
            PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(&handles),
            null_mut(),
            null(),
        ))
        .context("attach terminal job")?;
        checked(CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr().cast(),
            cwd.as_ptr(),
            &startup.StartupInfo,
            &mut proc,
        ))
        .context("create ConPTY process")?;
        drop(OwnedHandle::from_raw_handle(proc.hThread));
        let process = Process { handle: OwnedHandle::from_raw_handle(proc.hProcess), pid: proc.dwProcessId };
        Ok((Pty { console, job }, process, File::from(reader), File::from(writer)))
    }
}
