import { useEffect, useRef, useState } from "react";
import { IconClose, IconPaperclip } from "../components/icons";
import { prepareFile } from "../lib/attach";
import { useWorkspace, useWorkspaceStore } from "../store/context";
import { CHAT_HARNESSES, type TabId } from "../store/workspace";

type Point = { x: number; y: number };
type Props = {
  blob: Blob;
  active: boolean;
  tab: TabId;
  warn(message: string): void;
  remove(): void;
  resume(): void;
};

/** Draw only onto a user-requested snapshot. The live page never receives the annotation. */
export function Still({ blob, active, tab, warn, remove, resume }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [loaded, ready] = useState(false);
  const [busy, wait] = useState(false);
  const [mark, point] = useState<Point>();
  const store = useWorkspaceStore();
  const draft = useWorkspace((s) => {
    if (tab === "new") return !s.starting && !s.welcome ? "new" : null;
    const t = s.thread.data;
    return t && tab === "t:" + t.id && s.live[t.id]?.owner !== "terminal" && !t.session.profile?.startsWith("orion:") &&
      CHAT_HARNESSES.includes(t.harness) ? t.id : null;
  });

  useEffect(() => {
    const el = canvas.current!;
    const url = URL.createObjectURL(blob);
    const image = new Image();
    ready(false);
    image.onload = () => {
      const ctx = el.getContext("2d");
      if (!ctx) return;
      el.width = image.width;
      el.height = image.height;
      ctx.drawImage(image, 0, 0);
      if (mark) {
        const r = Math.max(10, el.width / 35);
        ctx.beginPath();
        ctx.arc(mark.x * el.width, mark.y * el.height, r, 0, Math.PI * 2);
        for (const [i, color] of ["--emp-color-on-accent", "--emp-color-accent"].entries()) {
          ctx.lineWidth = r * (i ? .15 : .3);
          ctx.strokeStyle = getComputedStyle(el).getPropertyValue(color).trim();
          ctx.stroke();
        }
      }
      ready(true);
    };
    image.onerror = () => warn("This snapshot couldn’t be displayed.");
    image.src = url;
    return () => {
      image.onload = image.onerror = null;
      URL.revokeObjectURL(url);
    };
  }, [blob, mark, warn]);

  async function attach() {
    const el = canvas.current;
    if (!el || !draft) return;
    wait(true);
    try {
      const png = await new Promise<Blob | null>((done) => el.toBlob(done, "image/png"));
      if (!png) throw new Error();
      const file = await prepareFile(new File([png], "Preview.png", { type: "image/png" }));
      const s = store.getState();
      if (!el.isConnected || s.activeTab !== tab || (tab === "new" && s.starting)) return;
      if (file.error) return warn(file.error);
      void s.attachFiles(draft, [file]);
      resume();
    } catch { warn("Couldn’t add this snapshot to the draft."); }
    finally { wait(false); }
  }

  return <div className="emp-preview__still" hidden={!active}>
    <div className="emp-preview__photo">
      <canvas ref={canvas} aria-label="Preview snapshot" onClick={(event) => {
        if (busy) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        point({ x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height });
      }} />
    </div>
    <div className="emp-preview__row">
      {mark ? <button className="emp-link" type="button" onClick={() => point(undefined)}>Clear mark</button> : <small>Click to mark a spot</small>}
      {draft && <button className="emp-button emp-button--small" type="button" disabled={!loaded || busy} onClick={() => void attach()}>
        <IconPaperclip />Add to draft
      </button>}
      <button className="emp-icon-button" type="button" title="Discard snapshot" aria-label="Discard snapshot" onClick={remove}><IconClose /></button>
    </div>
  </div>;
}
