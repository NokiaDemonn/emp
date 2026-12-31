# EMP Screen

Watch a Windows app from your Mac or use the PC’s main display with the Mac mouse and keyboard. EMP Screen is independent of EMP Link and chat. Closing a chat leaves screen sharing active. Background commands may have no visible windows.

## Connect

1. Sign in to the same personal Tailscale account on both computers. Keep the PC awake and unlocked.
2. On the Mac, choose **EMP → Devices → View screen** beside the Windows PC. You can open **EMP Screen** directly if only one Windows PC is online.
3. In Edge or Chrome **on the Windows PC**, open the private address shown on the Mac. You can bookmark it. Current versions use port **8444**.

### Use the PC from the Mac

1. Click **Download EMP Control**. Open `EMP-Control.exe` as your regular Windows user. This is a locally built, unsigned Windows x64 app. Keep Windows security protections on. You can review [the source](../../apps/screen-control) before using it.
2. Check the Mac name on the PC. Enter the six digits shown in **EMP Screen** on that Mac, then click **Share and allow control**. This shares the main display, including notifications, and lets the Mac operate your Windows session. Only approve a Mac you trust. Leave the helper running.
3. The picture opens in **Watch**. Click **Control** in the Mac viewer, click inside the picture and type. Right-click, drag and scroll work there. Press **Esc** or switch to another app to return to **Watch**. This keeps sharing the picture. A fresh click on **Control** is required to resume input.
4. End the entire session with **Stop sharing** or **Ctrl+Alt+F10** on the PC. Closing either the helper or the Mac viewer also ends it. To reconnect, open the helper again and enter a new code. There’s no automatic reconnect or startup service.

Use Control for Windows Ctrl and Option for Alt. Common Command shortcuts such as ⌘C, ⌘V and ⌘Z operate within Windows. The **PC** menu sends the Windows key or Escape. The PC’s keyboard layout determines what appears. There is no clipboard sync. If an app needs admin rights or Windows locks, return to the PC. The helper won’t run elevated.

### Watch a window or display

Click **Choose what to share** in the Windows browser. Pick an app window or **Entire screen**, click **Share** and leave the tab open. Browser sessions are always view only. Click **Stop sharing** in the browser before using the helper on the same viewer. Close the tab or the viewer to end this share.

On the Mac, select **Keep on top** to watch alongside EMP. In Watch mode, double-click or pinch to zoom, then drag or scroll to pan. Select **Fit** to show the full image. The green window button enters full screen.

## Privacy and connection

The Mac viewer opens a private, foreground [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) route on HTTPS **8444**, backed by a random loopback port. It leaves the Mac phone service on 443, earlier viewers on 8443 and the Windows EMP Link service alone. No public Funnel or router configuration is needed. HTTPS must be enabled. Tailscale HTTPS certificates put the Mac’s DNS name in public certificate logs.

The receiver checks the selected personal PC’s IP address, login, host and HTTPS forwarding headers. Only one publisher can stream. The browser path requires a matching origin and only accepts media. The native path rejects browser origins and requires a one-session code. A successful pairing or five mismatches rotates the code. The native helper connects outbound to one same-owner Mac, verifies TLS, captures the primary display and starts with input disabled. It accepts only the defined input events. Use one online personal Mac when connecting the Windows helper.

The viewer receives pictures through a local pipe. It never serves pictures over HTTP. Browser video uses H.264 or JPEG. Native sharing uses JPEG up to 1920 × 1080, with one frame in flight. No audio capture, stored frames or keystroke log. A stalled stream, screen lock or changed display can end sharing. If the image freezes, check both devices, close the Windows helper and pair again.

## Build on macOS

Use Rust, Swift, the macOS SDK and Go 1.26 or newer. The build cross-compiles the Windows helper and bundles it with the Mac viewer. To install from the repo root, close the viewer and back up your old copy first.

```sh
crates/emp-screen/build.sh
ditto "target/release/EMP Screen.app" "$HOME/Applications/EMP Screen.app"
codesign --verify --strict --deep "$HOME/Applications/EMP Screen.app"
```

## Tests

The regular tests use generated pictures and synthetic local input. The optional private network test requires a connected Mac, one online Windows peer, Chrome and Playwright. Close the current viewer before running that test. Test the final Windows build on a regular desktop by typing in an empty editor, dragging a harmless window and trying both stop controls.

```sh
cargo test -p emp-screen
cargo clippy -p emp-screen --all-targets -- -D warnings
(cd apps/screen-control && go test -race ./... && GOOS=windows GOARCH=amd64 go vet ./...)
export EMP_SCREEN_TEST_DIR="$(mktemp -d)"
node crates/emp-screen/tests/browser.cjs
swiftc crates/emp-screen/mac/Decoder.swift crates/emp-screen/tests/DecodeTest.swift -o "$EMP_SCREEN_TEST_DIR/decode"
"$EMP_SCREEN_TEST_DIR/decode" "$EMP_SCREEN_TEST_DIR/"*.test
swiftc crates/emp-screen/mac/{Input,Display}.swift crates/emp-screen/tests/InputTest.swift -o "$EMP_SCREEN_TEST_DIR/input"
"$EMP_SCREEN_TEST_DIR/input"
cargo test -p emp-screen browser_loopback -- --ignored --nocapture
```
