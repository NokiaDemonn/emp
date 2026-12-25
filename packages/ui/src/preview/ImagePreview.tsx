import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconCapture, IconFit, IconMinimize, IconPlus } from "../components/icons";
import { useWorkspace } from "../store/context";
import { fitScale, zoomOffset, type Size } from "./geometry";
import { Still } from "./Still";
import { Tool } from "./Tool";
import { useSpace } from "./useSpace";

type Props = {
  path: string;
  read(path: string): Promise<Blob>;
  revision: number;
  reload(): void;
  width: number;
  expanded: boolean;
  warn(message: string): void;
  close(): void;
  bar: ReactNode;
  message: ReactNode;
};

const MAX_ZOOM = 8;

/** Snapshot just the visible pixels, without the window, controls or backdrop. */
function captureImage(image: HTMLImageElement, view: HTMLDivElement) {
  const rect = image.getBoundingClientRect();
  const sx = image.naturalWidth / rect.width;
  const sy = image.naturalHeight / rect.height;
  const w = Math.min(view.clientWidth * sx, image.naturalWidth);
  const h = Math.min(view.clientHeight * sy, image.naturalHeight);
  const scale = Math.min(1, Math.sqrt(4_000_000 / (w * h)), 8192 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error();
  ctx.drawImage(image, view.scrollLeft * sx, view.scrollTop * sy, w, h, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
}

// A picture has an intrinsic shape. Keep it out of WebKit's standalone image
// document, which puts it at the top of a full-height white browser page.
export function ImagePreview({ path, read, revision, reload, width, expanded, warn, close, bar, message }: Props) {
  const tab = useWorkspace((s) => s.activeTab);
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | undefined>(undefined);
  const [bounds, space] = useSpace();
  const [url, source] = useState<string>();
  const [size, measure] = useState<Size>();
  const [failed, fail] = useState(false);
  const [zoom, setZoom] = useState<number>();
  const [still, keep] = useState<Blob>();
  const [before, compare] = useState(false);
  const [busy, wait] = useState(false);
  const showStill = before && !!still;
  const fit = size ? fitScale(size, space) : 0;
  const scale = Math.max(zoom ?? fit, fit);
  const w = (size?.width ?? 0) * scale;
  const h = (size?.height ?? 0) * scale;
  const visible = { width: Math.min(w, space.width), height: Math.min(h, space.height) };
  const offset = useRef<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = dialog.current!;
    if (expanded) el.showModal();
    else el.show();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, [expanded]);

  useEffect(() => {
    let active = true;
    let objectURL: string | undefined;
    source(undefined);
    measure(undefined);
    fail(false);
    setZoom(undefined);
    keep(undefined);
    compare(false);
    void read(path).then((blob) => {
      if (!active) return;
      objectURL = URL.createObjectURL(blob);
      source(objectURL);
    }).catch(() => { if (active) fail(true); });
    return () => {
      active = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [path, read, revision]);

  function zoomTo(next: number, x = visible.width / 2, y = visible.height / 2) {
    const el = viewport.current;
    if (!size || !scale || !el || showStill) return;
    const value = Math.min(MAX_ZOOM, Math.max(fit, next));
    if (value === scale) {
      if (value === fit) setZoom(undefined);
      return;
    }
    const factor = value / scale;
    offset.current = {
      left: zoomOffset(el.scrollLeft, x, factor, visible.width, Math.min(space.width, w * factor)),
      top: zoomOffset(el.scrollTop, y, factor, visible.height, Math.min(space.height, h * factor)),
    };
    setZoom(value === fit ? undefined : value);
  }
  useLayoutEffect(() => {
    if (offset.current) viewport.current?.scrollTo(offset.current);
    offset.current = null;
  }, [zoom]);

  async function capture() {
    const image = photo.current;
    const view = viewport.current;
    if (!image || !view || busy) return;
    wait(true);
    try {
      const result = await captureImage(image, view);
      if (!result) throw new Error();
      if (image === photo.current) { keep(result); compare(true); }
    } catch { if (image === photo.current) warn("Couldn’t capture this image."); }
    finally { wait(false); }
  }

  const label = path.split("/").pop() || "Image";
  return <dialog className="emp-preview emp-picture" ref={dialog} aria-label="Image preview"
    style={expanded ? undefined : { width }} data-floating={expanded || undefined}
    data-small={!expanded && width < 410 || undefined}
    onClick={(e) => { if (expanded && e.target === e.currentTarget) close(); }}
    onCancel={(e) => { e.preventDefault(); if (showStill) compare(false); else close(); }}
    onKeyDown={(e) => {
      // Keep workspace shortcuts from opening another panel behind the modal.
      if (expanded && !((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p")) e.stopPropagation();
      if (e.defaultPrevented || e.target instanceof HTMLInputElement) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (showStill) compare(false);
        else close();
      } else if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
        e.preventDefault();
        zoomTo(e.key === "0" ? fit : e.key === "-" ? scale / 1.5 : scale * 1.5);
      }
    }}>
    <div className="emp-picture__bounds" ref={bounds} />
    <div className="emp-picture__content" data-ready={!!size || undefined} style={{ width: visible.width || undefined }}>
      {bar}
      {message}
      {failed ? <div className="emp-preview__empty" role="alert">
        <strong>Image unavailable</strong><p>Check the file or open it in the default app. Preview supports images up to 32 MB.</p>
        <button type="button" className="emp-button" onClick={reload}>Try again</button>
      </div> : <>
        {!size && <span role="status" className="emp-picture__loading">Loading…</span>}
        <div className="emp-picture__stage" style={showStill ? { height: Math.min(space.height, Math.max(visible.height, 160)) } : undefined}>
          <div className="emp-picture__viewport" ref={viewport} style={visible}
            data-zoomed={scale > fit || undefined} data-hidden={showStill || !size || undefined}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary) return;
              const el = e.currentTarget;
              el.setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
            }}
            onPointerMove={(e) => {
              const start = drag.current;
              if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const dx = start.x - e.clientX;
              const dy = start.y - e.clientY;
              if (Math.hypot(dx, dy) > 3) start.moved = true;
              if (start.moved) e.currentTarget.scrollTo(start.left + dx, start.top + dy);
            }}
            onPointerUp={(e) => {
              if (!drag.current || drag.current.moved || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const rect = e.currentTarget.getBoundingClientRect();
              zoomTo(scale > fit ? fit : Math.max(1, fit * 2), e.clientX - rect.left, e.clientY - rect.top);
            }}
            onLostPointerCapture={() => { drag.current = undefined; }}>
            {url && <img ref={photo} src={url} alt={label} draggable={false} style={{ width: w, height: h }}
              onLoad={(e) => {
                const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                if (width && height) measure({ width, height });
                else fail(true);
              }} onError={() => fail(true)} />}
          </div>
          {still && <Still blob={still} active={showStill} tab={tab} warn={warn}
            remove={() => { keep(undefined); compare(false); }} resume={() => compare(false)} />}
        </div>
        {size && <div className="emp-picture__controls">
          <span className="emp-picture__dimensions">{size.width} × {size.height}</span>
          {!showStill && <>
            <Tool label="Zoom out" disabled={scale <= fit} run={() => zoomTo(scale / 1.5)}><IconMinimize /></Tool>
            <button type="button" title="Actual size" aria-label="Actual size" onClick={() => zoomTo(1)}>
              {Math.round(scale * 100)}%
            </button>
            <Tool label="Zoom in" disabled={scale >= MAX_ZOOM} run={() => zoomTo(scale * 1.5)}><IconPlus /></Tool>
            <Tool label="Fit image" pressed={scale === fit} run={() => zoomTo(fit)}><IconFit /></Tool>
          </>}
          {still ? <button className="emp-link" type="button" onClick={() => compare(!before)}>{before ? "Show image" : "Show snapshot"}</button> :
            <Tool label="Capture preview" disabled={busy} run={() => void capture()}><IconCapture /></Tool>}
        </div>}
      </>}
    </div>
  </dialog>;
}
