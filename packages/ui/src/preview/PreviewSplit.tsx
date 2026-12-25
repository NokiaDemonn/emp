import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useHost, useWorkspace } from "../store/context";
import { imagePath } from "./model";
import { PreviewPane } from "./PreviewPane";
import "./preview.css";
import "./picture.css";

const MIN_CHAT = 360;
const MIN_VIEW = 324;

/** Keep the conversation (including its terminal, draft and scroll state) mounted. */
export function PreviewSplit({ children }: { children: ReactNode }) {
  const host = useHost();
  const tab = useWorkspace((s) => s.activeTab);
  const page = useWorkspace((s) => s.previews[s.activeTab]);
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [share, setShare] = useState(.5);
  const [dragging, drag] = useState(false);
  const [expanded, expand] = useState(false);
  const [docked, dock] = useState(false);
  const photo = host.preview?.readImage && page ? imagePath(page.entries[page.index]) : undefined;
  const visible = !!page && !!host.preview;
  const narrow = width < MIN_CHAT + MIN_VIEW;
  // Pictures open above an unchanged conversation. Keep an explicit dock
  // choice while browsing pictures, independent of a page's expanded state.
  const floating = !!photo && (narrow || !docked);
  const full = visible && !photo && (narrow || expanded);
  const clamp = (next: number) => Math.round(Math.max(MIN_VIEW, Math.min(width - MIN_CHAT, next)));
  const size = clamp(width * share);

  useLayoutEffect(() => {
    const el = area.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => { expand(false); dock(false); drag(false); }, [tab, visible]);
  useLayoutEffect(() => { if (full || floating) drag(false); }, [full, floating]);

  return (
    <div ref={area} className="emp-split" data-full={full || undefined} data-split={visible || undefined} data-dragging={dragging || undefined}>
      <div className="emp-split__work" inert={full}>{children}</div>
      {page && host.preview && <>
        {!full && !floating && <div className="emp-split__divider" role="separator" aria-label="Resize preview" tabIndex={0}
          aria-orientation="vertical" aria-valuemin={MIN_CHAT} aria-valuemax={width - MIN_VIEW} aria-valuenow={width - size}
          aria-valuetext={size + " pixels of preview"} title="Drag to resize · Double-click to reset"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            drag(true);
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId) || !area.current) return;
            setShare(clamp(area.current.getBoundingClientRect().right - e.clientX) / width);
          }}
          onLostPointerCapture={() => drag(false)} onDoubleClick={() => setShare(.5)}
          onKeyDown={(e) => {
            const next = { ArrowLeft: size + 24, ArrowRight: size - 24, Home: width - MIN_CHAT, End: MIN_VIEW };
            if (!Object.hasOwn(next, e.key)) return;
            e.preventDefault();
            setShare(clamp(next[e.key as keyof typeof next]) / width);
          }} />}
        <PreviewPane key={tab} page={page} viewer={host.preview} width={full ? width : size} dragging={dragging}
          photo={photo} expanded={full || floating}
          toggle={narrow ? undefined : photo ? () => dock(!docked) : () => expand(!expanded)} />
      </>}
    </div>
  );
}
