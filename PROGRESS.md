# Progress

Newest session first. Commit or push only when explicitly requested.

## 2026-12-09 — Native Windows daemon, desktop reconnect, and NSIS smoke test

**Branch** `windows-port`, based on `1581575dce28c27cb9343d01d5d88686d0fcc736`.

The Windows x64 daemon builds with MSVC and serves the existing authenticated WebSocket on `127.0.0.1`. The Unix socket and launchd paths remain available on macOS. Windows launches ConPTY processes in a private job before the first thread runs, so closing the shell, stopping the terminal, or losing the daemon also cleans up descendants. Structured agents, resume and takeover, external session and dev server inspection, linked local attachments, phone access, and external schedules return unavailable on Windows. The native desktop starts or authenticates to the adjacent bundled daemon. It skips automatic import and starts on demand on Windows.

**Passed on this PC**

- Native Rust tests for `emp-core` and `empd`: 19 core and 56 daemon tests. The desktop TypeScript and development-host tests also passed.
- `node scripts/smoke-windows-daemon.mjs target/x86_64-pc-windows-msvc/release/empd.exe` used a disposable profile. Verified authentication, rejection before hello and of invalid tokens and foreign origins, one daemon per profile, and explicit unavailable errors for resume, takeover, and phone enable. Verified ConPTY input and output, native resize to 112×37, exit code 7, and descendant cleanup after normal shell exit, explicit terminal stop, and forced daemon termination.
- `node scripts/smoke-windows-desktop.mjs apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/emp-desktop.exe` launched the release desktop binary in WebView2 using a separate disposable profile. The normal window close and reopen kept the daemon PID and live shell ID. The restarted desktop displayed output from the same shell, including an environment variable set before closing.
- The NSIS setup ran without an elevated administrator token. It registered EMP under HKCU and installed `emp-desktop.exe` plus `empd.exe` in a fresh test folder. The installed daemon matched the release sidecar by SHA-256. The installed app passed the same WebView2 smoke test, including bundled daemon startup, normal close and reopen, and terminal I/O in the original shell. The disposable installation then uninstalled and cleared its registration.

**Installer** The local build produced `apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/EMP_0.1.0_x64-setup.exe` (4.81 MiB), with SHA-256 `C050A529CE86832B1B9F25AA0D4DE2B98AC2A022F8B5446C1782B45A368E2C87`. Run `npm ci` and `scripts/build-windows.ps1` with the MSVC Rust toolchain available to reproduce the installer.

Clean-machine WebView2 provisioning, upgrade and reboot behavior, and macOS regression execution remain unverified. Windows login startup is unavailable in this preview. The installer is local and unsigned.

## 2026-12-09 — Windows profile protection and singleton

**Branch** `windows-port` at `1581575dce28c27cb9343d01d5d88686d0fcc736`. Applied the macOS handoff patch and added the Windows platform work below.

**Changed:** The daemon and desktop host now share `emp-core`'s profile lookup; the browser development host uses the same `%LOCALAPPDATA%\EMP` default and honors `EMP_DATA_DIR`. Windows profiles require absolute paths. A native file-lock guard is acquired before the serving daemon opens SQLite or creates its token; a competing startup exits without opening state. The lock file stays on disk, while the OS releases its lock on process exit/crash. Windows permissions use handle-based protected DACLs granting access only to the current user and LocalSystem, with ownership checks and reparse-point rejection for the root and existing children. Private writes use uniquely named temporary files, apply the private ACL before writing bytes, and replace the destination. Unix mode checks, launchd code, and Unix-socket transport remain in their platform paths; Windows server setup uses the existing authenticated loopback WebSocket and Ctrl+C shutdown signal. The desktop host's Windows bootstrap is still to be ported.

**Toolchain:** Installed `stable-x86_64-pc-windows-msvc` (Rust 1.100.1) with rustfmt and Clippy alongside the existing GNU toolchain. Did not change the default toolchain. Visual Studio 2019 Build Tools was already available. Downloaded locked Rust dependencies; `Cargo.lock` adds only `emp-core`'s direct `windows-sys` dependency.

**Verified on Windows:** `cargo +stable-x86_64-pc-windows-msvc test --locked --offline -p emp-core` (19 passed), including ACL inspection, replacement writes, paths with spaces/non-ASCII text, profile isolation, a separate lock-holder process, forced-exit lock recovery, and native junction rejection. `cargo +stable-x86_64-pc-windows-msvc clippy --locked --offline -p emp-core --all-targets -- -D warnings` passed (Cargo also reports the pre-existing unused workspace `thiserror` dependency). `node --experimental-strip-types --test apps/desktop/emp-connect.test.mjs` passed against a disposable discovery/token fixture, including foreign Host/Origin rejection. No personal sessions or profile tokens were used. `git diff --check` passed. macOS execution and the full UI check were not run on this host.

**Full daemon build status:** `cargo +stable-x86_64-pc-windows-msvc check --locked -p empd` reaches the daemon and fails on 25 existing Windows-port errors in attachments, structured driver process groups/Codex Unix sockets, server process inspection, and PTY signals. The log is in ignored `target/windows-daemon-check.log`. Profile primitives are compiled and tested, but the daemon lock/transport wiring cannot be exercised end to end until these modules are ported. No runnable Windows daemon, desktop build, installer, or release has been produced; no EMP acceptance milestone is complete.

**Next:** Finish implementation-order step 3: native process ownership and ConPTY cleanup, platform-gated external-session inspection and driver sockets, and bundled `empd.exe` bootstrap/reconnect in the Windows desktop host. Unsupported integrations must return explicit unavailable errors, never success stubs or ownership bypasses. Then run daemon authentication/origin tests and a real shell/reconnect smoke test using an isolated absolute profile before packaging an MSVC/NSIS build artifact. Install/upgrade/reboot acceptance, signing, publication, and download-channel changes remain unverified.

## 2026-12-09 — Start Windows desktop rollout (macOS handoff)

**Branch:** `main` at `1581575` (`~/Desktop/EMP-public`). All changes local and uncommitted; the private EMP development checkout and the installed apps were left unchanged.

**Changed:** Recorded the standalone-first rollout in [PLAN.md](PLAN.md). EMP Doctor and the PTY launcher now share shell selection and executable lookup. The Windows branch selects the system `cmd.exe` with `/D`, searches absolute paths for native `.exe` binaries, and intentionally excludes script shims. The macOS shell and Unix permissions check remain in place. This is preparation, not a buildable Windows port yet.

**Verified on macOS (reported in handoff):** `cargo test --locked -p empd doctor::tests` (2 tests), `cargo test --locked -p empd terminals::tests` (5 tests), and `git diff --check`. Used the public checkout's own Cargo target output; reusing the other checkout's target cache mixed incompatible protocol/store artifacts. Windows-only code was not compiled or run, and no installer was built.

**Next:** Windows profile location and ACLs, daemon singleton and sidecar bootstrap over the existing authenticated loopback WebSocket, then ConPTY process ownership and a Windows build artifact. Confirm which real Windows machine or VM will be used for install/reconnect/upgrade verification. Signing, release, and site download changes remain separate approval gates.
