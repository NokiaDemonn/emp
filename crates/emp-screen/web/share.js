"use strict";

const action = document.getElementById("action");
const title = document.getElementById("title");
const statusLine = document.getElementById("status");
const mac = location.hostname.split(".")[0];
document.getElementById("mac").textContent = mac;
let current;

function finish(session, reason) {
  if (current !== session) return;
  current = null;
  clearTimeout(session.timeout);
  clearInterval(session.heartbeat);
  session.reader?.cancel().catch(() => {});
  session.stream?.getTracks().forEach((track) => track.stop());
  if (session.encoder?.state !== "closed") session.encoder?.close();
  session.socket?.close();
  document.body.classList.remove("live");
  document.title = "EMP Screen";
  title.textContent = "Screen sharing is off";
  statusLine.textContent = reason;
  action.textContent = "Choose what to share";
  action.disabled = false;
}

function dimensions(frame, limit) {
  const w = frame.displayWidth,
    h = frame.displayHeight;
  const scale = Math.min(1, limit / w, (limit * 9) / (16 * h));
  return [Math.max(2, Math.floor((w * scale) / 2) * 2), Math.max(2, Math.floor((h * scale) / 2) * 2)];
}

// The only upstream data is the user-selected video. Throttle *before*
// encoding so dropped source frames never break an AVC prediction chain.
function send(session, kind, bytes) {
  if (current !== session || session.socket.readyState !== WebSocket.OPEN) return;
  const data = new Uint8Array(1 + bytes.byteLength);
  data[0] = kind.charCodeAt(0);
  data.set(bytes, 1);
  session.socket.send(data);
  session.pending++;
}

function configure(s, w, h) {
  if (s.encoder?.state !== "closed") s.encoder?.close();
  s.width = w;
  s.height = h;
  s.key = 0;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      if (s.encoder !== encoder || current !== s) return;
      const config = metadata?.decoderConfig?.description;
      if (config) {
        const header = new Uint8Array(4 + config.byteLength);
        header.set([w >> 8, w & 255, h >> 8, h & 255]);
        header.set(new Uint8Array(config), 4);
        send(s, "A", header);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      send(s, chunk.type === "key" ? "K" : "D", data);
    },
    error() {
      if (s.encoder === encoder) s.useJPEG = true;
    },
  });
  s.encoder = encoder;
  const large = Math.ceil(w / 16) * Math.ceil(h / 16) > 8192;
  encoder.configure({
    codec: large ? "avc1.420032" : "avc1.420028",
    width: w,
    height: h,
    framerate: 20,
    bitrate: Math.min(9_000_000, Math.max(1_200_000, w * h * 3)),
    latencyMode: "realtime",
    avc: { format: "avc" },
  });
}

async function transmit(s) {
  const track = s.stream.getVideoTracks()[0];
  s.reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
  s.useJPEG = !window.VideoEncoder;
  let last = -Infinity;
  while (current === s) {
    const { done, value: frame } = await s.reader.read();
    if (done) break;
    try {
      if (current !== s || s.pending >= (s.useJPEG ? 2 : 5) || s.socket.bufferedAmount > 650000) continue;
      const now = performance.now();
      if (now - last < (s.useJPEG ? 115 : 40)) continue;
      if (!s.useJPEG) {
        const [w, h] = dimensions(frame, 2560);
        try {
          if (s.width !== w || s.height !== h) configure(s, w, h);
          if (s.encoder.encodeQueueSize < 2) {
            s.encoder.encode(frame, { keyFrame: s.key++ % 60 === 0 });
            last = now;
          }
          continue;
        } catch {
          s.useJPEG = true;
        }
      }
      // Some Windows graphics drivers cannot encode H.264 in the browser.
      const [w, h] = dimensions(frame, 1920);
      if (s.canvas?.width !== w || s.canvas?.height !== h) s.canvas = new OffscreenCanvas(w, h);
      s.canvas.getContext("2d", { alpha: false }).drawImage(frame, 0, 0, w, h);
      const image = await s.canvas.convertToBlob({ type: "image/jpeg", quality: 0.84 });
      send(s, "J", new Uint8Array(await image.arrayBuffer()));
      last = now;
    } finally {
      frame.close();
    }
  }
  finish(s, "Sharing ended. You can pick another window or display.");
}

async function share() {
  if (current) return finish(current, "The Mac can no longer see your screen.");
  const s = (current = { pending: 0 });
  action.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 20, max: 20 } },
      audio: false,
      systemAudio: "exclude",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "exclude",
    });
    if (current !== s) return stream.getTracks().forEach((t) => t.stop());
    s.stream = stream;
    const track = stream.getVideoTracks()[0];
    track.contentHint = "detail";
    track.onended = () => finish(s, "The Mac can no longer see your screen.");
    track.onmute = () => finish(s, "The source is unavailable. Unlock the PC or pick another window.");
    action.textContent = "Stop sharing";
    action.disabled = false;
    title.textContent = "Connecting to " + mac;
    statusLine.textContent = "Keep EMP Screen open on the Mac.";
    s.timeout = setTimeout(
      () => finish(s, "Check Tailscale on both computers and reopen EMP Screen."),
      12000,
    );
    const socket = (s.socket = new WebSocket("wss://" + location.host + "/send"));
    socket.onclose = () => finish(s, "The Mac disconnected. Keep EMP Screen open there to share again.");
    socket.onmessage = (event) => {
      if (s !== current) return;
      if (event.data === "busy")
        return finish(s, "Another tab or EMP Control is sharing. Stop that session first.");
      s.alive = performance.now();
      if (event.data === "ok") {
        s.pending = Math.max(0, s.pending - 1);
        if (!s.live) {
          s.live = true;
          clearTimeout(s.timeout);
          document.body.classList.add("live");
          title.textContent = "Sharing with " + mac;
          document.title = "Sharing · EMP Screen";
          statusLine.textContent =
            "Keep this tab open. You can switch apps and stop sharing here or from the browser’s sharing bar.";
        }
      }
      if (event.data !== "ready") return;
      s.heartbeat = setInterval(() => {
        if (performance.now() - s.alive > 20000)
          finish(s, "The connection dropped. Check Tailscale and try again.");
      }, 4000);
      transmit(s).catch(() =>
        finish(s, "Couldn’t read this display. Choose it again or try another window."),
      );
    };
  } catch (err) {
    finish(
      s,
      err.name === "NotAllowedError"
        ? "Nothing was shared. Choose a window or display when you’re ready."
        : "Open this page in Edge or Chrome and choose a window or display.",
    );
  }
}

if (navigator.mediaDevices?.getDisplayMedia && window.MediaStreamTrackProcessor) {
  action.disabled = false;
  action.addEventListener("click", share);
} else {
  statusLine.textContent = "Open this link in an up-to-date version of Edge or Chrome on Windows.";
}
window.addEventListener("pagehide", () => {
  if (current) finish(current, "Sharing ended.");
});
