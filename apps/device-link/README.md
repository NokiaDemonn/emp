# EMP Link for Windows

Use **Devices** to see the EMP chats on your Windows PC from your Mac or phone. For direct access from your phone, the PC must be awake and running EMP and EMP Link. Your Mac can be asleep.

## Start on Windows

1. Connect the devices to Tailscale with the same personal account. Open EMP on the PC. Check that the chats you want are visible there. Import any missing chats in Windows EMP.
2. Close any older EMP Link window. Open **EMP Link Phone.exe**. This is a locally built, unsigned Windows x64 companion. You can review the source under `apps/device-link`. Keep Windows security protections on.
3. Review the sharing notice and press Enter to start. If Tailscale prompts for setup, use private [Serve](https://tailscale.com/docs/features/tailscale-serve) with MagicDNS and HTTPS. Leave public Funnel off. [HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) put the PC's Tailscale DNS name in public certificate logs.
4. Keep the window open. It shows your PC name, a direct phone link, a **Phone code** and a **Mac code**. Use each code within ten minutes. Keep them private.

## Choose how to connect

- **From EMP on your phone** — Refresh your existing Mac EMP page, then choose **Menu → Devices**. Enter the PC name, tap **Add PC**, enter the **Phone code** and tap **Connect to chats**. On later visits you can choose a recently paired PC. If the Mac page asks you to pair with the Mac first, use Mac EMP's **Settings → Phone**.
- **From your phone when the Mac is asleep** — In Safari, open the **Direct phone link** shown on Windows. Bookmark this page. Enter the **Phone code** to connect. You can open your Mac workspace from **Menu → Devices** when the Mac comes online.
- **From the Mac app** — Choose **Devices → Pair** beside the Windows PC. Enter the **Mac code**. The Mac app and one phone page can use the PC at the same time. To move from one phone page to another, disconnect the PC in the first page.

Use **Threads** to browse or search. The computer name above a chat identifies its workspace. You can switch workspaces with **Devices**. Switching keeps chat drafts and subscriptions separate. **Disconnect** clears unsent PC drafts on that viewer and leaves jobs on the PC running.

**Close the EMP Link window on Windows to end all sharing and invalidate both codes.** After disconnection, a code can reconnect for ten minutes while EMP Link stays open. Restart the helper for fresh codes after expiry or eight wrong attempts. PC codes stay in memory. Refreshing or reopening the viewer requires entering the code again.

## Watch or control the PC while working in EMP

On the Mac, choose **Devices → View screen** or open **EMP Screen**. On the PC, open the address from the Mac in Edge or Chrome. Select **Choose what to share** for view-only browser sharing. For mouse and keyboard access, select **Download EMP Control**, open it and enter the Mac viewer’s code. Click **Share and allow control** on Windows, then **Control** on the Mac.

**Esc** on the Mac returns to Watch. **Ctrl+Alt+F10** on Windows stops EMP Control. Screen sharing and chat access have separate controls. See [EMP Screen](../../crates/emp-screen/README.md) for setup and privacy details.

## Access and limits

- Pair only devices you trust. A viewer can read indexed chats, project and agent information, receive EMP events and manage chat groups. On builds with agent messaging, it can send prompts and attachments, answer questions and stop turns. Agents keep their Windows permissions and may change files or run commands.
- The Windows preview at `windows-port` commit `6df35a4` disables starting, messaging and watching agent sessions. That build can show indexed conversations and events published by EMP, including finished imports. Live turns and replies require a Windows build with agent support. Saved chats and renames on older daemons can be temporary.
- EMP Link provides access to EMP workspaces only. It has no desktop video, mouse, keyboard or terminal streaming. It uses the current Windows EMP profile, a loopback listener, Tailscale Serve over HTTPS on port 8443, a same-account login check and separate random pairing codes. The EMP daemon credential stays on Windows.
- **Online** means Tailscale sees the PC. If pairing fails, keep EMP and EMP Link open, verify that Serve has started and check Tailscale connectivity to TCP 8443. An existing Serve or Funnel endpoint on that port is left alone. No router port forwarding is needed.

## Build and test

With the repository's npm dependencies installed and Go 1.24 or newer, run these commands from this folder.

```sh
go vet ./...
go test -count=1 -race ./...
./build.sh
```

The build script packages the production browser interface into `dist/EMP Link Phone.exe`. Pass a different output filename as the first argument if needed. A source-only build without the browser assets refuses to start sharing.

For the optional integration test, set `EMP_LINK_TEST_BINARY` to the absolute path of a built empd executable before running the tests. It uses a temporary home, a fresh data directory and no initial import. From the repository root, `npm run check` includes the phone destination and preference tests.
