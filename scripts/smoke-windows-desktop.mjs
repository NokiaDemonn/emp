// Exercise the built or installed Windows desktop app using an isolated WebView2 data folder
// and EMP profile. The debug listener is loopback-only and lasts for this smoke test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { alive, connect, output, readJson, rpcSocket, until, write } from "./smoke-windows-daemon.mjs";

async function reservePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((e) => e ? reject(e) : resolve()));
  return port;
}

async function launch(exe, profile, webview) {
  const port = await reservePort();
  const app = spawn(exe, [], {
    cwd: dirname(exe),
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      EMP_DATA_DIR: profile,
      WEBVIEW2_USER_DATA_FOLDER: webview,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
  });
  const exited = once(app, "exit");
  // Keep a rejection handled until the caller waits for the app to exit.
  exited.catch(() => {});
  try {
    const target = await until("EMP's WebView2 page", async () => {
      if (app.exitCode !== null) throw new Error(`EMP exited early with code ${app.exitCode}`);
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })
        .then((r) => r.json()).catch(() => []);
      return pages.find((page) => page.type === "page" && /^(http:\/\/tauri\.localhost|https:\/\/tauri\.localhost)\//.test(page.url));
    }, 25_000);
    const cdp = await rpcSocket(target.webSocketDebuggerUrl, { cdp: true });
    return { app, cdp, exited };
  } catch (error) {
    app.kill();
    await exited.catch(() => {});
    throw error;
  }
}

async function evaluate(cdp, expression) {
  const result = await cdp.call("Runtime.evaluate", { expression, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result?.value;
}

async function terminalPage(cdp) {
  await until("authenticated WebView2", async () => {
    const status = await evaluate(cdp, "document.querySelector('.emp-statusbar')?.innerText");
    if (status?.includes("empd ready")) return true;
    return false;
  }, 20_000).catch(async (error) => {
    const status = await evaluate(cdp, "document.querySelector('.emp-statusbar [title]')?.title || document.body.innerText.slice(0, 300)");
    throw new Error(`${error.message}: ${status}`);
  });
  if (await evaluate(cdp, "!!document.querySelector('section[aria-label=Terminals]')")) return;
  assert.equal(await evaluate(cdp, `(() => {
    const button = [...document.querySelectorAll('button')].find((b) => /^Terminals?\\b/i.test(b.innerText));
    button?.click();
    return Boolean(button);
  })()`), true);
}

async function closeWindow({ app, cdp, exited }) {
  const script = `$p = Get-Process -Id ${app.pid} -ErrorAction Stop; if (-not $p.CloseMainWindow()) { exit 1 }`;
  const close = spawn("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    windowsHide: true, stdio: "ignore",
  });
  assert.deepEqual(await once(close, "exit"), [0, null], "close the EMP window normally");
  await until("desktop process exit", () => app.exitCode !== null);
  assert.deepEqual(await exited, [0, null]);
  cdp.close();
}

assert.equal(process.platform, "win32");
assert.ok(process.argv[2], "Pass the built or installed desktop executable.");
const exe = resolve(process.argv[2]);
const dir = await mkdtemp(join(tmpdir(), "emp-desktop-smoke-"));
const profile = join(dir, "profile café");
const webview = join(dir, "webview");
let desktop;
let rpc;
try {
  desktop = await launch(exe, profile, webview);
  console.log("Opened the desktop WebView2 page.");
  await terminalPage(desktop.cdp);
  const connection = await connect(profile);
  ({ rpc } = connection);
  assert.equal((await rpc.call("terminals.list")).length, 0);
  assert.equal(await evaluate(desktop.cdp, `(() => {
    const button = document.querySelector('button[aria-label="New shell"]');
    button?.click();
    return Boolean(button);
  })()`), true);
  const shell = await until("shell started by desktop", async () => (await rpc.call("terminals.list"))[0]);
  assert.ok(alive(shell.pid));
  await write(rpc, shell.id, "set EMP_RECONNECT=retained-shell-state");
  await closeWindow(desktop);
  console.log("Closed the first desktop window normally.");
  assert.ok(alive(connection.info.pid));
  assert.ok(alive(shell.pid));

  desktop = await launch(exe, profile, webview);
  console.log("Reopened the desktop WebView2 page.");
  await terminalPage(desktop.cdp);
  assert.equal((await readJson(join(profile, "daemon.json"))).pid, connection.info.pid);
  assert.equal((await rpc.call("terminals.list"))[0].id, shell.id);
  await until("existing shell view opened", () => evaluate(desktop.cdp, "!!document.querySelector('.xterm-helper-textarea')"));
  await evaluate(desktop.cdp, "document.querySelector('.xterm-helper-textarea').focus()");
  await desktop.cdp.call("Input.insertText", { text: "echo %EMP_RECONNECT%" });
  await desktop.cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await desktop.cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await until("retained shell state printed inside the reopened desktop", async () => {
    return (await output(rpc, shell.id)).includes("retained-shell-state") &&
      await evaluate(desktop.cdp, "document.querySelector('.xterm-rows')?.innerText.includes('retained-shell-state')");
  });
  await rpc.call("terminals.kill", { terminalId: shell.id });
  await until("desktop shell process cleaned up", () => !alive(shell.pid));
  await closeWindow(desktop);
  console.log("Desktop bootstrapped the bundled daemon. Closing and reopening preserved the daemon PID, live shell and WebView2 terminal I/O.");
} finally {
  rpc?.close();
  if (desktop?.app.exitCode === null && desktop?.app.signalCode === null) desktop.app.kill();
  await desktop?.exited.catch(() => {});
  const discovery = await readJson(join(profile, "daemon.json"));
  if (discovery?.pid && alive(discovery.pid)) {
    process.kill(discovery.pid);
    await until("test daemon shutdown", () => !alive(discovery.pid));
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
}
