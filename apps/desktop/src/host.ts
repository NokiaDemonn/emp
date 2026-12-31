// EmpHost for EMP.app (Tauri) and a plain browser tab (the dev host). Browser and Tauri APIs
// (localStorage, navigator.clipboard, Notification, @tauri-apps/*) are allowed here, never in @emp/ui.
import { Channel, invoke } from "@tauri-apps/api/core";
import type { DictationUpdate, EmpHost, EmpWindowControls } from "@emp/ui";
import { macPreview, browserPreview } from "./preview";
import { getCurrentWindow } from "@tauri-apps/api/window";

const PREFS_PREFIX = "emp:prefs:";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** A notification click focuses EMP; the first focus soon after runs that notification's action. */
const CLICK_WINDOW_MS = 30_000;
let pendingClick: { run: () => void; at: number } | null = null;
if (inTauri) {
  window.addEventListener("focus", () => {
    const p = pendingClick;
    pendingClick = null;
    if (p && Date.now() - p.at < CLICK_WINDOW_MS) p.run();
  });
}

async function tauriNotify(title: string, body?: string) {
  const n = await import("@tauri-apps/plugin-notification");
  if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return;
  n.sendNotification({ title, body });
}

function macWindowControls(): EmpWindowControls {
  const view = getCurrentWindow();
  const report = (err: unknown) => console.warn("[emp] window control failed", err);
  return {
    minimize: () => void view.minimize().catch(report),
    toggleMaximize: () => void view.toggleMaximize().catch(report),
    close: () => void view.close().catch(report),
    startDragging: () => void view.startDragging().catch(report),
    onMaximizedChange(cb) {
      let disposed = false;
      let latest = 0;
      const refresh = () => {
        const id = ++latest;
        void view.isMaximized().then((value) => {
          if (!disposed && id === latest) cb(value);
        }).catch(report);
      };
      // StrictMode can unmount the rail before the native subscription resolves.
      let unsubscribe: (() => void) | undefined;
      void view.onResized(refresh).then((stop) => {
        if (disposed) return stop();
        unsubscribe = stop;
        refresh();
      }).catch(report);
      return () => {
        disposed = true;
        unsubscribe?.();
      };
    },
  };
}

const macDictation: NonNullable<EmpHost["dictate"]> = (report) => {
  const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
  const events = new Channel<DictationUpdate>(report);
  const failed = () => report({ kind: "error", text: "Dictation couldn't connect. Reopen EMP and try again." });
  const started = invoke("start_dictation", { id, events });
  void started.catch(failed);
  // A tab can close before the bridge has even delivered the start command.
  const stop = (cancel: boolean) => {
    void started.then(() => invoke("stop_dictation", { id, cancel })).catch(failed);
  };
  return { finish: () => stop(false), cancel: () => stop(true) };
};

export function createDefaultHost(): EmpHost {
  const clipboard = navigator.clipboard;
  const mac = inTauri && navigator.platform.startsWith("Mac");
  return {
    kind: inTauri ? "emp-desktop" : "browser",
    preview: mac ? macPreview : !inTauri ? browserPreview : undefined,
    windowControls: mac ? macWindowControls() : undefined,
    dictate: mac ? macDictation : undefined,
    download(name, data) {
      if (mac) return data.arrayBuffer().then((bytes) => invoke<boolean>("export_file", bytes, {
        headers: { "x-emp-filename": encodeURIComponent(name) },
      }));
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    },
    notify(title, body, onClick) {
      if (inTauri) {
        pendingClick = onClick ? { run: onClick, at: Date.now() } : null;
        void tauriNotify(title, body).catch((err: unknown) => console.warn("[emp] notification failed", err));
      } else if ("Notification" in window && Notification.permission === "granted") {
        const n = new Notification(title, { body, tag: `emp:${title}`, silent: false });
        n.onclick = () => {
          window.focus();
          n.close();
          onClick?.();
        };
      } else {
        console.info(`[emp] ${title}${body ? `: ${body}` : ""}`);
      }
    },
    // EMP.app asks macOS on the first notification; System Settings → Notifications manages it.
    notificationPermission: () => (inTauri ? "granted" : "Notification" in window ? Notification.permission : "denied"),
    requestNotifications: async () => inTauri || ("Notification" in window && (await Notification.requestPermission()) === "granted"),
    prefs: {
      async get(key) {
        const raw = localStorage.getItem(PREFS_PREFIX + key);
        if (raw === null) return undefined;
        try {
          return JSON.parse(raw) as unknown;
        } catch {
          return undefined;
        }
      },
      async set(key, value) {
        if (value === undefined || value === null) localStorage.removeItem(PREFS_PREFIX + key);
        else localStorage.setItem(PREFS_PREFIX + key, JSON.stringify(value));
      },
    },
    theme: {
      get: () => ({}),
      subscribe: () => () => {},
    },
    openExternal(url) {
      if (mac) return invoke<boolean>("open_web_url", { url }).catch(() => false);
      window.open(url, "_blank", "noopener,noreferrer");
    },
    suggestNote: mac ? (params) => invoke("suggest_note", { params }) : undefined,
    reviewPrompt: mac ? (params) => invoke("review_prompt", { params }) : undefined,
    openFile: mac ? (path, reveal) => invoke<void>("open_file", { path, reveal }) : undefined,
    clipboard: clipboard
      ? {
          read: () => clipboard.readText(),
          write: (text) => clipboard.writeText(text),
        }
      : undefined,
  };
}
