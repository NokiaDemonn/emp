import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { empConnectPlugin, empDataDir } from "./emp-connect.ts";

test("profile discovery uses the platform location and an isolated override", async (t) => {
  const previous = process.env.EMP_DATA_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.EMP_DATA_DIR;
    else process.env.EMP_DATA_DIR = previous;
  });
  delete process.env.EMP_DATA_DIR;
  const expected = process.platform === "win32"
    ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "EMP")
    : join(homedir(), "Library", "Application Support", "EMP");
  assert.equal(empDataDir(), expected);

  const dir = await mkdtemp(join(tmpdir(), "emp-connect-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.EMP_DATA_DIR = dir;
  assert.equal(empDataDir(), dir);
  const synthetic = "synthetic-test-token-never-used-by-a-daemon";
  const wsUrl = "ws://127.0.0.1:47357/ws";
  await writeFile(join(dir, "token"), synthetic);
  await writeFile(join(dir, "daemon.json"), JSON.stringify({ wsUrl, tokenPath: join(dir, "token") }));

  let handler;
  empConnectPlugin().configureServer({ middlewares: { use(_route, fn) { handler = fn; } } });
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const get = (headers) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: server.address().port, path: "/__emp/connect", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, cache: res.headers["cache-control"], body: JSON.parse(body) }));
    });
    req.on("error", reject);
    req.end();
  });

  const local = await get({ host: "127.0.0.1", origin: "http://127.0.0.1:5174" });
  assert.equal(local.status, 200);
  assert.equal(local.cache, "no-store");
  assert.deepEqual(local.body, { wsUrl, token: synthetic });
  for (const headers of [
    { host: "foreign.example" },
    { host: "localhost", origin: "https://foreign.example" },
    { host: "127.0.0.1.nip.io" },
  ]) {
    const denied = await get(headers);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.token, undefined);
  }
  assert.equal(await readFile(join(dir, "token"), "utf8"), synthetic);
});
