//! Handle-based ACL updates: never follow a profile junction or a private-file reparse point.

use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::{null, null_mut};

use anyhow::{Context, Result, ensure};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SE_FILE_OBJECT, SetSecurityInfo,
};
use windows_sys::Win32::Security::{
    DACL_SECURITY_INFORMATION, EqualSid, GetSecurityDescriptorDacl, GetTokenInformation, OWNER_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, READ_CONTROL, WRITE_DAC,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

struct Local(*mut c_void);

impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: each value is allocated by an API documented to require LocalFree.
        unsafe {
            LocalFree(self.0);
        }
    }
}

fn succeeded(ok: i32) -> io::Result<()> {
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

/// Aligned token buffer; SID pointers returned by GetTokenInformation stay inside it.
fn user_token() -> Result<Vec<usize>> {
    let mut raw = null_mut();
    // SAFETY: valid process pseudo-handle and output pointer; the handle is owned below.
    unsafe {
        succeeded(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw))?;
    }
    // SAFETY: OpenProcessToken returned a new, valid owned handle.
    let token = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut size = 0;
    // SAFETY: null buffer with size zero asks for the required buffer length.
    unsafe {
        GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
    }
    ensure!(size > 0, "could not size the Windows user token");
    let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
    // SAFETY: the aligned buffer has at least the requested number of bytes.
    unsafe {
        succeeded(GetTokenInformation(token.as_raw_handle(), TokenUser, buffer.as_mut_ptr().cast(), size, &mut size))?;
    }
    Ok(buffer)
}

pub(super) fn protect_children(path: &Path) -> Result<()> {
    // Existing explicit ACEs can survive inherited DACL updates. Protect every existing child
    // too, including SQLite WAL files. Reparse points cause startup to fail closed.
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        protect_path(&entry.path())?;
        if entry.file_type()?.is_dir() {
            protect_children(&entry.path())?;
        }
    }
    Ok(())
}

pub(super) fn protect_path(path: &Path) -> Result<()> {
    let file = OpenOptions::new()
        .access_mode(READ_CONTROL | WRITE_DAC)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .with_context(|| format!("open {} for profile protection", path.display()))?;
    protect_file(&file).with_context(|| format!("protect {}", path.display()))
}

pub(super) fn protect_file(file: &File) -> Result<()> {
    let metadata = file.metadata()?;
    ensure!(metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0, "EMP profile contains a reparse point");
    ensure!(metadata.is_dir() || metadata.is_file(), "EMP profile needs regular files and directories");
    let token = user_token()?;
    // SAFETY: the aligned buffer contains a TOKEN_USER returned by GetTokenInformation.
    let sid = unsafe { (*(token.as_ptr().cast::<TOKEN_USER>())).User.Sid };
    let mut owner = null_mut();
    let mut descriptor = null_mut();
    // SAFETY: all output pointers are valid; the allocated descriptor is freed below.
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            null_mut(),
            null_mut(),
            &mut descriptor,
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32).into());
    }
    let _owner_descriptor = Local(descriptor);
    ensure!(!owner.is_null(), "Windows profile object has no owner");
    // SAFETY: both SIDs are backed by live API-owned buffers.
    ensure!(unsafe { EqualSid(owner, sid) } != 0, "EMP profile must be owned by the current Windows user");

    let mut sid_text = null_mut();
    // SAFETY: SID is valid; converted text is freed using LocalFree.
    unsafe {
        succeeded(ConvertSidToStringSidW(sid, &mut sid_text))?;
    }
    let _sid_text = Local(sid_text.cast());
    let mut len = 0;
    // SAFETY: ConvertSidToStringSidW returns a NUL-terminated UTF-16 string.
    let user = unsafe {
        while *sid_text.add(len) != 0 {
            len += 1;
        }
        String::from_utf16(std::slice::from_raw_parts(sid_text, len))?
    };
    // Only this user and LocalSystem can access the object. Directories propagate both ACEs.
    let inherit = if metadata.is_dir() { "OICI" } else { "" };
    let sddl: Vec<u16> = format!("D:P(A;{inherit};FA;;;{user})(A;{inherit};FA;;;SY)").encode_utf16().chain(Some(0)).collect();
    let mut descriptor = null_mut();
    // SAFETY: SDDL is NUL-terminated; the result remains allocated through SetSecurityInfo.
    unsafe {
        succeeded(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut descriptor, null_mut()))?;
    }
    let _descriptor = Local(descriptor);
    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl = null_mut();
    // SAFETY: the descriptor is valid and all output pointers are writable.
    unsafe {
        succeeded(GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted))?;
    }
    ensure!(present != 0 && !dacl.is_null(), "private Windows ACL is missing");
    // SAFETY: valid file handle, live DACL, no owner/group/SACL change. Protected disables
    // inheritance from permissive parents; this API fails on volumes without ACL support.
    let status = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            dacl,
            null(),
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32).into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Security::{
        ACCESS_ALLOWED_ACE, GetAce, GetSecurityDescriptorControl, IsWellKnownSid, SE_DACL_PROTECTED, WinLocalSystemSid,
    };
    use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;
    use windows_sys::Win32::System::SystemServices::ACCESS_ALLOWED_ACE_TYPE;

    fn assert_private(path: &Path) {
        let file = OpenOptions::new()
            .access_mode(READ_CONTROL)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .unwrap();
        let mut dacl = null_mut();
        let mut descriptor = null_mut();
        // SAFETY: valid handle and writable outputs; descriptor is freed below.
        assert_eq!(
            unsafe {
                GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    &mut dacl,
                    null_mut(),
                    &mut descriptor,
                )
            },
            0
        );
        let _descriptor = Local(descriptor);
        let mut control = 0;
        let mut revision = 0;
        // SAFETY: descriptor is live; control and revision are writable.
        unsafe {
            succeeded(GetSecurityDescriptorControl(descriptor, &mut control, &mut revision)).unwrap();
        }
        assert_ne!(control & SE_DACL_PROTECTED, 0, "parent permissions cannot leak in");
        assert!(!dacl.is_null());
        // SAFETY: DACL and ACEs below belong to the live security descriptor.
        assert_eq!(unsafe { (*dacl).AceCount }, 2);
        let token = user_token().unwrap();
        let user = unsafe { (*(token.as_ptr().cast::<TOKEN_USER>())).User.Sid };
        let mut users = 0;
        let mut systems = 0;
        for index in 0..2 {
            let mut ace = null_mut();
            unsafe {
                succeeded(GetAce(dacl, index, &mut ace)).unwrap();
            }
            let ace = ace.cast::<ACCESS_ALLOWED_ACE>();
            unsafe {
                assert_eq!((*ace).Header.AceType, ACCESS_ALLOWED_ACE_TYPE as u8);
                assert_eq!((*ace).Mask, FILE_ALL_ACCESS);
                assert_eq!((*ace).Header.AceFlags, if path.is_dir() { 3 } else { 0 });
                let sid = std::ptr::addr_of_mut!((*ace).SidStart).cast();
                if EqualSid(sid, user) != 0 {
                    users += 1;
                } else if IsWellKnownSid(sid, WinLocalSystemSid) != 0 {
                    systems += 1;
                } else {
                    panic!("unexpected access to private file");
                }
            }
        }
        assert_eq!((users, systems), (1, 1));
    }

    #[test]
    fn profile_and_replaced_private_files_have_protected_user_system_acls() {
        let tmp = tempfile::tempdir().unwrap();
        let profile = tmp.path().join("EMP protected café");
        super::super::ensure_data_dir(&profile).unwrap();
        for name in ["token", "daemon.json"] {
            let path = profile.join(name);
            super::super::write_private(&path, b"synthetic fixture").unwrap();
            assert_private(&path);
            super::super::write_private(&path, b"synthetic replacement").unwrap();
            assert_private(&path);
        }
        // Existing children (including a database/WAL) get explicit protected ACLs too.
        let nested = profile.join("old subdir");
        fs::create_dir(&nested).unwrap();
        let db = nested.join("emp.db-wal");
        fs::write(&db, b"synthetic database").unwrap();
        super::super::ensure_data_dir(&profile).unwrap();
        for path in [&profile, &nested, &db] {
            assert_private(path);
        }
    }

    #[test]
    fn profile_junction_is_rejected_without_touching_its_target() {
        use windows_sys::Win32::System::IO::DeviceIoControl;
        use windows_sys::Win32::System::Ioctl::FSCTL_SET_REPARSE_POINT;
        use windows_sys::Win32::System::SystemServices::IO_REPARSE_TAG_MOUNT_POINT;
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("target");
        let junction = tmp.path().join("profile junction");
        fs::create_dir(&target).unwrap();
        fs::create_dir(&junction).unwrap();
        // A mount-point reparse buffer (junctions need no symlink privilege or Developer Mode).
        let print: Vec<u16> = target.to_str().unwrap().encode_utf16().collect();
        let substitute: Vec<u16> = format!(r"\??\{}", target.display()).encode_utf16().collect();
        let data_len = 8 + (substitute.len() + print.len() + 2) * 2;
        let mut buffer = Vec::new();
        buffer.extend_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
        for value in [data_len as u16, 0, 0, (substitute.len() * 2) as u16, ((substitute.len() + 1) * 2) as u16, (print.len() * 2) as u16] {
            buffer.extend_from_slice(&value.to_le_bytes());
        }
        for ch in substitute.into_iter().chain(Some(0)).chain(print).chain(Some(0)) {
            buffer.extend_from_slice(&ch.to_le_bytes());
        }
        let file =
            OpenOptions::new().write(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(&junction).unwrap();
        let mut returned = 0;
        // SAFETY: correctly sized mount-point buffer and a directory handle opened for write.
        unsafe {
            succeeded(DeviceIoControl(
                file.as_raw_handle(),
                FSCTL_SET_REPARSE_POINT,
                buffer.as_ptr().cast(),
                buffer.len() as u32,
                null_mut(),
                0,
                &mut returned,
                null_mut(),
            ))
            .unwrap();
        }
        drop(file);
        let error = super::super::ensure_data_dir(&junction).unwrap_err();
        assert!(format!("{error:#}").contains("reparse point"));
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        let profile = tmp.path().join("actual profile");
        super::super::ensure_data_dir(&profile).unwrap();
        let nested = profile.join("child junction");
        fs::rename(&junction, &nested).unwrap();
        let error = super::super::ensure_data_dir(&profile).unwrap_err();
        assert!(format!("{error:#}").contains("reparse point"));
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        fs::remove_dir(&nested).unwrap();
    }
}
