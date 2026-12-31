// Run with Node and Playwright installed. No real screen, credentials or network.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const live = process.env.EMP_SCREEN_LOOPBACK;
const out = process.env.EMP_SCREEN_TEST_DIR;
async function test(browser, mode) {
  const page = await browser.newPage({ viewport: { width: mode === "fallback" ? 340 : 912, height: 636 } });
  const errors = [],
    records = [];
  page.on("console", (v) => console.log(v.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  if (!live)
    await page.route("**/*", (r) => {
      const file = new URL(r.request().url()).pathname.slice(1) || "index.html";
      return ["index.html", "share.js", "style.css"].includes(file)
        ? r.fulfill({ path: path.join(__dirname, "../web", file) })
        : r.abort();
    });
  let websocket;
  if (!live)
    await page.routeWebSocket("**/send", (ws) => {
      websocket = ws;
      ws.onMessage((m) => {
        if (typeof m === "string") return ws.send("pong");
        records.push(m);
        ws.send("ok");
      });
      setTimeout(() => ws.send(mode === "busy" ? "busy" : "ready"), 40);
    });
  await page.addInitScript((mode) => {
    window.received = 0;
    if (mode === "fallback") window.VideoEncoder = undefined;
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      constructor(url) {
        super(url);
        this.addEventListener("message", (e) => {
          if (e.data === "ok") window.received++;
        });
      }
    };
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      window.constraints = options;
      if (mode === "cancel") throw new DOMException("Cancelled", "NotAllowedError");
      const c = document.createElement("canvas");
      c.width = 1280;
      c.height = 720;
      const g = c.getContext("2d");
      let i = 0;
      const draw = () => {
        g.fillStyle = "#f7f7f8";
        g.fillRect(0, 0, 1280, 720);
        g.fillStyle = "#1f2328";
        g.font = "500 40px system-ui";
        g.fillText("EMP   /   Display test", 68, 90);
        g.fillStyle = "#e8173f";
        g.fillRect(68, 140, 30 + (i++ % 100) * 11, 24);
        g.font = "28px monospace";
        g.fillText("Frame " + i, 68, 240);
        g.fillStyle = "#1f2328";
        for (let size = 11; size <= 20; size++) {
          g.font = size + "px monospace";
          g.fillText(
            size + "px   Visual check · 0123456789   ABCDEFGHIJKLMNOPQRSTUVWXYZ",
            68,
            300 + 32 * (size - 11),
          );
        }
      };
      draw();
      setInterval(draw, 50);
      const stream = c.captureStream(20);
      window.synthetic = stream.getVideoTracks()[0];
      return stream;
    };
  }, mode);
  await page.goto(live || "https://mac.test.ts.net:8444/");
  const action = page.locator("#action");
  if (out && mode === "video") await page.screenshot({ path: path.join(out, "before.png") });
  const start = Date.now();
  await action.click();
  assert.equal(await page.evaluate(() => constraints.audio), false);
  if (mode === "cancel" || mode === "busy") {
    await page.waitForFunction(() => document.querySelector("h1").textContent === "Screen sharing is off");
    assert.equal(records.length, 0);
    assert.match(
      await page.locator("#status").textContent(),
      mode === "cancel" ? /Nothing was shared/ : /Another tab/,
    );
  } else {
    if (live) {
      await page.waitForFunction(() => document.body.classList.contains("live"), null, { timeout: 7000 });
      await page.waitForFunction(() => window.received >= 15, null, { timeout: 10000 });
      console.log(mode, "15 acknowledgements in", Date.now() - start, "ms");
      const other = await browser.newPage();
      await other.goto(live);
      assert.match(
        await other.evaluate(
          async () =>
            new Promise((resolve) => {
              const ws = new WebSocket("wss://" + location.host + "/send");
              ws.onmessage = (e) => resolve(e.data);
            }),
        ),
        /busy/,
      );
      await other.close();
    } else {
      for (let i = 0; i < 220 && records.length < 17; i++) await new Promise((ok) => setTimeout(ok, 50));
      const kinds = records.map((r) => String.fromCharCode(r[0])).join("");
      console.log(
        mode,
        kinds,
        records.reduce((n, r) => n + r.length, 0),
        "bytes",
        errors,
      );
      if (!records.length)
        console.log(
          await page.evaluate(() => [
            document.body.innerText,
            window.synthetic.readyState,
            current?.pending,
            current?.encoder?.state,
            current?.useJPEG,
            current?.socket?.readyState,
            current?.socket?.bufferedAmount,
          ]),
        );
      assert.ok(records.length >= 12);
      if (mode === "fallback") assert.match(kinds, /^J+$/);
      else assert.match(kinds, /^(AK[AKD]+|J+)$/);
      if (out) {
        await page.screenshot({ path: path.join(out, mode + ".png") });
        const payload = Buffer.concat(
          records.flatMap((r) => {
            const length = Buffer.alloc(4);
            length.writeUInt32BE(r.length);
            return [length, r];
          }),
        );
        fs.writeFileSync(path.join(out, mode + ".test"), payload);
      }
    }
    if (mode === "fallback" && websocket) await websocket.close();
    else await action.click();
    await page.waitForFunction(() => document.querySelector("h1").textContent === "Screen sharing is off");
  }
  if (mode !== "cancel") assert.equal(await page.evaluate(() => synthetic.readyState), "ended");
  assert.equal(await action.isEnabled(), true);
  assert.deepEqual(errors, []);
  await page.close();
}
(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const mode of live ? ["video", "fallback", "cancel"] : ["video", "fallback", "busy", "cancel"])
      await test(browser, mode);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
