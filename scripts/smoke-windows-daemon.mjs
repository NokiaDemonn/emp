// Run against a Windows MSVC build with Node 22+. Creates and owns its test processes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export async function until(description, fn, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    return null;
  }
}

export function alive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

export async function rpcSocket(url, { cdp = false } = {}) {
  const socket = new WebSocket(url);
  await once(socket, "open", { signal: AbortSignal.timeout(5000) });
  let next = 0;
  return {
    close: () => socket.close(),
    async request(method, params) {
      const id = ++next;
      let receive;
      let closed;
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          receive = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id === id) resolve(message);
          };
          closed = () => reject(new Error(`Socket closed during ${method}`));
          socket.addEventListener("close", closed, { once: true });
          socket.addEventListener("message", receive);
          timer = setTimeout(() => reject(new Error(`No reply for ${method}`)), 5000);
          socket.send(JSON.stringify(cdp ? { id, method, params } : { jsonrpc: "2.0", id, method, params }));
        });
      } finally {
        clearTimeout(timer);
        socket.removeEventListener("message", receive);
        socket.removeEventListener("close", closed);
      }
    },
    async call(method, params) {
      const response = await this.request(method, params);
      if (response.error) throw new Error(`${method}: ${response.error.message}`);
      return response.result;
    },
  };
}

export async function connect(profile) {
  const info = await until("daemon discovery", () => readJson(join(profile, "daemon.json")));
  assert.match(info.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
  const token = (await readFile(join(profile, "token"), "utf8")).trim();
  const rpc = await rpcSocket(info.wsUrl);
  const hello = { protocolVersion: info.protocolVersion, client: { kind: "windows-smoke", version: "0" } };
  const unauthenticated = await rpc.request("projects.list");
  assert.equal(unauthenticated.error?.code, -32001);
  const bad = await rpc.request("hello", { ...hello, token: "synthetic-wrong-token" });
  assert.equal(bad.error?.code, -32001);
  const authenticated = await rpc.call("hello", { ...hello, token });
  assert.equal(authenticated.protocolVersion, info.protocolVersion);
  return { info, rpc };
}

async function launchChild(rpc, terminalId, cwd) {
  const pidFile = join(cwd, "child-pid");
  await rm(pidFile, { force: true });
  const ps = "[IO.File]::WriteAllText('child-pid', [string]$PID); Start-Sleep -Seconds 120";
  const encoded = Buffer.from(ps, "utf16le").toString("base64");
  await write(rpc, terminalId, `start "" /b powershell.exe -NoProfile -EncodedCommand ${encoded}`);
  return until("EMP-launched child's PID", async () => {
    const pid = Number(await readJson(pidFile));
    return pid && alive(pid) && pid;
  });
}

export async function write(rpc, terminalId, command) {
  await rpc.call("terminals.write", { terminalId, data: Buffer.from(`${command}\r`).toString("base64") });
}

export async function output(rpc, terminalId) {
  const snapshot = await rpc.call("terminals.attach", { terminalId });
  return Buffer.from(snapshot.scrollback, "base64").toString("utf8").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

async function smoke(exe) {
  const root = await mkdtemp(join(tmpdir(), "emp-win-smoke-"));
  const profile = join(root, "profile café");
  const cwd = join(root, "project café");
  await mkdir(cwd);
  const start = () => spawn(exe, ["--data-dir", profile, "serve", "--no-initial-import"], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const daemon = start();
  const done = once(daemon, "exit");
  let rpc;
  try {
    const connected = await connect(profile);
    ({ rpc } = connected);
    assert.equal(connected.info.pid, daemon.pid);
    assert.equal(connected.info.socket, "");
    const forbidden = await new Promise((resolve, reject) => {
      const options = { headers: { Origin: "https://example.invalid", Connection: "Upgrade", Upgrade: "websocket",
        "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" } };
      const req = get(connected.info.wsUrl.replace(/^ws/, "http"), options, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.on("upgrade", (_, socket) => {
        socket.destroy();
        reject(new Error("Foreign origin was upgraded"));
      });
    });
    assert.equal(forbidden, 403);
    const duplicate = start();
    assert.deepEqual(await once(duplicate, "exit", { signal: AbortSignal.timeout(5000) }), [0, null]);
    assert.equal((await readJson(join(profile, "daemon.json"))).pid, daemon.pid);
    assert.equal((await rpc.request("threads.takeover", { force: true })).error?.code, -32011);
    assert.equal((await rpc.request("terminals.open", { kind: "resume", cols: 80, rows: 25, force: true })).error?.code, -32011);
    assert.equal((await rpc.request("phone.enable")).error?.code, -32011);
    console.log("Authenticated loopback, rejected unauthenticated and foreign-origin clients, singleton, and unavailable integrations passed.");

    const open = () => rpc.call("terminals.open", { kind: "shell", cols: 80, rows: 25, cwd });
    const term = await open();
    const terminalId = term.id;
    assert.equal(term.cwd, cwd);
    await write(rpc, terminalId, "set EMP_SMOKE=console-input-ok");
    await write(rpc, terminalId, "echo %EMP_SMOKE%");
    try {
      await until("ConPTY input and output", async () => (await output(rpc, terminalId)).includes("\nconsole-input-ok"), 5000);
    } catch (error) {
      console.error("Disposable terminal output:", JSON.stringify(await output(rpc, terminalId)));
      throw error;
    }
    await rpc.call("terminals.resize", { terminalId, cols: 112, rows: 37 });
    const measure = "[Console]::WriteLine(('EMP_SIZE={0}x{1}' -f [Console]::WindowWidth,[Console]::WindowHeight))";
    await write(rpc, terminalId, `powershell.exe -NoProfile -EncodedCommand ${Buffer.from(measure, "utf16le").toString("base64")}`);
    await until("actual ConPTY size 112x37", async () => (await output(rpc, terminalId)).includes("EMP_SIZE=112x37"));

    const child = await launchChild(rpc, terminalId, cwd);
    await write(rpc, terminalId, "exit 7");
    const stopped = await until("normal shell exit", async () => {
      const { info } = await rpc.call("terminals.attach", { terminalId });
      return info.state === "exited" && info;
    });
    assert.equal(stopped.exitCode, 7);
    await until("normal exit cleaned up its descendant", () => !alive(child));
    assert.equal(alive(term.pid), false);

    const killed = await open();
    const other = await launchChild(rpc, killed.id, cwd);
    await rpc.call("terminals.kill", { terminalId: killed.id });
    await until("terminal kill cleaned up the shell and child", () => !alive(killed.pid) && !alive(other));
    console.log("ConPTY input, output, native resize, exit code, and normal/explicit process tree cleanup passed.");

    const crashed = await open();
    const last = await launchChild(rpc, crashed.id, cwd);
    daemon.kill();
    await done;
    await until("daemon crash cleaned up the shell and child", () => !alive(crashed.pid) && !alive(last));
    console.log("Daemon exit released the Windows job and cleaned up all its terminal processes.");
  } finally {
    rpc?.close();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill();
    await done.catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.platform, "win32");
  await smoke(resolve(process.argv[2] ?? "target/debug/empd.exe"));
}
