import { Channel, invoke } from "@tauri-apps/api/core";
import type { PreviewHost, PreviewStatus } from "@emp/ui";

/** Browser hosts can embed sites that permit framing. No parent access, popups or top navigation. */
export const browserPreview: PreviewHost = {
  mount(slot, target, report) {
    if (target.kind !== "web") throw new Error("Local files require EMP for Mac.");
    const frame = document.createElement("iframe");
    frame.title = "Preview content";
    frame.sandbox.add("allow-scripts", "allow-forms");
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText = "position:absolute;top:0;left:50%;transform-origin:0 0;border:0;background:white;";
    let deadline = 0;
    let width: number | null = null;
    function fit() {
      const { width: w, height: h } = slot.getBoundingClientRect();
      const vw = width ?? w;
      if (!vw || !w) return;
      const zoom = Math.min(1, w / vw);
      frame.style.width = vw + "px";
      frame.style.height = Math.round(h / zoom) + "px";
      frame.style.transform = "scale(" + zoom + ") translateX(-50%)";
    }
    function finished() { window.clearTimeout(deadline); report({ loading: false }); }
    function failed() { report({ loading: false, error: "This site may require a separate browser window." }); }
    frame.onload = finished;
    frame.onerror = failed;
    function reload() {
      report({ loading: true });
      window.clearTimeout(deadline);
      deadline = window.setTimeout(failed, 20000);
      frame.src = target.value;
    }
    reload();
    slot.append(frame);
    const observer = new ResizeObserver(fit);
    observer.observe(slot);
    return {
      layout(next, hidden) {
        width = next;
        frame.style.visibility = hidden ? "hidden" : "";
        fit();
      },
      navigate(action) { if (action === "reload") reload(); },
      dispose() {
        observer.disconnect();
        window.clearTimeout(deadline);
        frame.onload = frame.onerror = null;
        frame.remove();
      },
    };
  },
};

// The native child is an independent WKWebView without Tauri's scripts, scheme handlers or storage.
// Position it in CSS pixels over the reserved rectangle. Never draw over a workspace dialog or menu.
export const macPreview: PreviewHost = {
  pickFile: () => invoke<string | null>("pick_preview_file"),
  async readImage(path) {
    const bytes = await invoke<ArrayBuffer>("read_preview_image", { path });
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    const mime: Record<string, string> = { jpg: "jpeg", tif: "tiff", svg: "svg+xml", ico: "x-icon" };
    return new Blob([bytes], { type: "image/" + (mime[ext] ?? ext) });
  },
  mount(slot, target, report) {
    const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
    let disposed = false;
    let hidden = true;
    let viewport: number | null = null;
    let last = "";
    let frame = 0;
    const root = slot.closest(".emp-root")!;
    const events = new Channel<PreviewStatus>((update) => { if (!disposed) report(update); });
    const fail = () => { if (!disposed) report({ loading: false, error: "The Mac viewer couldn’t open this preview." }); };
    const start = invoke("start_preview", { id, target, events });
    void start.catch(fail);
    function command(action: string, bounds?: object) {
      void start.then(() => {
        if (!disposed || action === "close") return invoke("control_preview", { id, action, bounds });
      }).catch(fail);
    }

    // Use the workspace's hit testing as well as the layout flags. Native content sits above
    // all CSS, including the drawer sliding in, portalled popovers, and modal backdrops.
    function update() {
      frame = 0;
      if (disposed) return;
      const rect = slot.getBoundingClientRect();
      const hostWidth = document.documentElement.clientWidth;
      const hostHeight = document.documentElement.clientHeight;
      const clipped = rect.width < 2 || rect.height < 2 || rect.left < -1 || rect.right > hostWidth + 1 ||
        rect.top < -1 || rect.bottom > hostHeight + 1;
      // A rounded phone screen has no content at its extreme corners.
      const radius = viewport ? parseFloat(getComputedStyle(slot).borderTopLeftRadius) || 0 : 0;
      const edge = Math.min(.5, Math.max(.02, radius / rect.width));
      const covered = hidden || clipped || document.hidden ||
        !!root.querySelector('dialog[open], [aria-modal="true"], .emp-workspace-menu[data-open]') ||
        [edge, .5, 1 - edge].some((x) => [.02, .5, .98].some((y) =>
          document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y) !== slot));
      const bounds = covered ? null : {
        x: rect.x, y: rect.y, width: rect.width, height: rect.height, hostWidth, hostHeight, viewport, radius,
      };
      const key = JSON.stringify(bounds);
      if (key === last) return;
      last = key;
      if (bounds) command("place", bounds);
      else command("hide");
    }
    const schedule = () => { if (!frame && !disposed) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    resize.observe(slot);
    resize.observe(root);
    const layers = new MutationObserver(schedule);
    layers.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "data-open", "aria-expanded", "class", "style"] });
    root.addEventListener("transitionend", schedule);
    document.addEventListener("visibilitychange", schedule);
    return {
      navigate(action) { command(action); },
      layout(width, suspend) {
        viewport = width;
        hidden = suspend;
        if (hidden) { last = "null"; command("hide"); }
        else schedule();
      },
      async snapshot() {
        const bytes = await invoke<ArrayBuffer>("capture_preview", { id });
        return new Blob([bytes], { type: "image/png" });
      },
      dispose() {
        disposed = true;
        resize.disconnect();
        layers.disconnect();
        root.removeEventListener("transitionend", schedule);
        document.removeEventListener("visibilitychange", schedule);
        cancelAnimationFrame(frame);
        command("close");
      },
    };
  },
};
