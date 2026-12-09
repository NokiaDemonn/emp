# Plan

**Goal:** Ship native Windows builds of EMP, Archives 47, XDesign, and Orion as standalone apps before shipping Orion Studio.

**Done when:** Each app has its own installable Windows build, passes its workflow on a clean Windows machine as a standard user, and has an approved download channel. A successful compile or browser preview does not count as acceptance.

## Milestones

- [ ] **EMP:** Start with a bundled `empd.exe`, a protected per-user data directory, one daemon per profile, authenticated loopback WebSocket, and a real ConPTY shell. Preserve launchd and Unix sockets on macOS. Verify that closing and reopening the app reconnects to the same live shell, projects persist after a reboot, and exiting a shell cleans up its processes. Support for external agents, resume/takeover, phone access, and login startup must be verified individually or marked unavailable in the first preview. Do not bypass session-ownership checks.
- [ ] **Archives 47:** Port the `alpha/archives-app` standalone build. Validate a separate notes library, editing and reopen, search/links, file and attachment dialogs, import/export, and backup/restore. Preserve its data boundary from Studio.
- [ ] **XDesign:** Port the standalone target on `validation/alpha-2026-09-14`. Validate saving/reopening projects, native file dialogs, exports, and real WebView2/GPU output for the FX canvas. Check media and shortcuts on Windows rather than assuming Chromium preview is equivalent.
- [ ] **Orion:** Port the standalone editor target on `validation/alpha-2026-09-14`. Validate open/edit/save on paths containing spaces and non-ASCII text, PTY and process cleanup, Git, preview, keybindings, and explicitly supported agent CLI installs.
- [ ] **Orion Studio:** Integrate the proven Windows platform layers last. Treat the WKWebView browser and AppKit window controls as Windows-specific work, not features inherited by switching installers. Verify the integrated app's data paths, permissions, plugins, and cross-app navigation.

## EMP implementation order

1. Share native executable discovery and shell selection between Doctor and the PTY launcher. Handle `.exe` first; npm `.cmd`/PowerShell shims require separate launch and quoting tests.
2. Implement a Windows-native per-profile daemon lock and protect the profile, discovery, and bearer token with Windows ACLs. Keep bind addresses on loopback and the existing `hello` handshake and origin rules; align the desktop host, daemon, and dev host on one profile path. Use disposable profiles for tests.
3. Port the Windows process lifetime and bootstrap: bundled sidecar discovery/start/reconnect, real ConPTY and cleanup of owned process trees. Isolate Unix permissions, sockets, signals, process inspection, and symlinks behind platform-specific paths. Disable unavailable integrations explicitly; do not use a success stub for actions that were not performed.
4. Build `x86_64-pc-windows-msvc` on a Windows runner. Stage the Tauri `.ico` and correctly named `empd-x86_64-pc-windows-msvc.exe`; bundle a per-user NSIS setup `.exe` with WebView2 provisioning. Start with a non-publishing build artifact. Smoke-test install, launch, daemon reconnect, upgrade without profile loss, and uninstall in a clean Windows 11 environment before announcing support.

## Shared checks for Archives, XDesign, and Orion

- Use a cross-platform edition launcher: the existing npm commands use POSIX inline environment assignment, request `tauri/macos-private-api`, and select Mac `app` bundles. Preserve each app's ID, dataset, and resource list; port the distribution-license manifest and recovery checks for the Windows target instead of skipping them.
- After the first native build, check Windows Credential Manager persistence and profile isolation, command discovery and process-tree cancellation, and NTFS paths/permissions. The locked keyring falls back to its mock backend on Windows without the native feature. The media-budget test currently calls Unix `symlink` unconditionally; replace with equivalent platform fixtures, including a Windows reparse point.
- Verify Windows file activation for `.xdesign` and path-to-file-URI conversion for Orion's LSP. Archives Downloads and connector features can ship separately from library core if their Windows safeguards are not ready.

## Out of scope for the first preview

- Windows on ARM, Microsoft Store, and a WSL dependency for the desktop app.
- Immediate parity for macOS-only integrations or a change to existing macOS distribution.

## Decisions

- 2026-12-09 — Continue on branch `windows-port` from `1581575dce28c27cb9343d01d5d88686d0fcc736`. Use `%LOCALAPPDATA%\EMP` by default and an absolute `EMP_DATA_DIR` for disposable profiles. Tests use the native MSVC Rust toolchain. See [PROGRESS.md](PROGRESS.md) for implementation and acceptance status.
- 2026-12-09 — Start from `EMP-public` `main` and keep the macOS development checkout separate. Validate Windows 11 x64 first. Signing and publishing are separate gates; pre-release builds must not be presented as production downloads.
- References: [Tauri Windows installer](https://v2.tauri.app/distribute/windows-installer/) · [Tauri Windows code signing](https://v2.tauri.app/distribute/sign/windows/).
