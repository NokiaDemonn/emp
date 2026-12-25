import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Thread } from "@emp/protocol";
import { ColorWheel } from "../components/ColorWheel";
import { IconPlus } from "../components/icons";
import { ThreadActivity } from "../components/ThreadActivity";
import { ThreadDialog, useTitleEditor } from "../components/ThreadDialog";
import { ThreadPicker } from "../components/ThreadPicker";
import { threadTitle } from "../store/threadTitles";
import { isDark } from "../lib/color";
import { useClient, useWorkspace } from "../store/context";
import type { SpotlightPin } from "../store/workspace";
import { useThreadDrop } from "./ThreadGroups";
import "../styles/spotlight.css";

export function Spotlight() {
  const pins = useWorkspace((s) => s.spotlight);
  const pin = useWorkspace((s) => s.setSpotlight);
  const drop = useThreadDrop((id) => pin(id, true));
  const [adding, setAdding] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const first = pins[0]?.threadId;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [first]);

  return (
    <section className="emp-spotlight" aria-label="Spotlight" data-drop={drop.over || undefined} {...drop.props}>
      <header className="emp-label">
        <span className="emp-dither" aria-hidden="true" />Spotlight
        <span className="emp-row__spacer" />
        {first && <button type="button" className="emp-icon-button" title="Pin a chat" aria-label="Pin a chat" onClick={() => setAdding(true)}><IconPlus /></button>}
      </header>
      <div className="emp-spotlight__list" ref={list}>
        {pins.map((p) => <Banner key={p.threadId} pin={p} />)}
        {!first && (
          <button type="button" className="emp-pin emp-pin--empty" onClick={() => setAdding(true)}>
            <IconPlus />Pin a chat
          </button>
        )}
      </div>
      {adding && <ThreadPicker purpose="pin" close={() => setAdding(false)} onPick={(t) => pin(t.id, true)} />}
    </section>
  );
}

/** A filter, a collapsed group or an older page can all hide a pinned thread.
 * Only ask for its metadata when the workspace doesn't already have it. */
function usePinnedThread(id: string) {
  const client = useClient();
  const ready = useWorkspace((s) => s.connection.state === "ready");
  // Off-page pins may cache an earlier automatic title. Refresh that copy
  // when a rename or reset comes from another window.
  const edit = useWorkspace((s) => s.titleEdits.get(id));
  const thread = useWorkspace((s) => {
    if (s.thread.data?.id === id) return s.thread.data;
    const row = s.threads.items.find((t) => t.id === id);
    if (row) return row;
    for (const g of s.groups.data ?? []) {
      const member = g.threads.find((t) => t.id === id);
      if (member) return member;
    }
    return s.savedThreads.data?.find((t) => t.id === id) ?? null;
  });
  const [other, setOther] = useState<Thread | null>();
  useEffect(() => {
    if (thread) {
      setOther(thread);
      return;
    }
    if (!ready) return;
    let alive = true;
    client.request("threads.get", { threadId: id }).then(
      (t) => { if (alive) setOther(t); },
      () => { if (alive) setOther(null); },
    );
    return () => { alive = false; };
  }, [id, client, ready, thread, edit]);
  return thread ?? other;
}

function PinSurface({ color, selected, children }: { color: string | null; selected?: boolean; children: ReactNode }) {
  const style = color ? ({ "--emp-pin-color": color } as CSSProperties) : undefined;
  return (
    <div className="emp-pin" style={style} data-tint={color ? (isDark(color) ? "dark" : "light") : undefined} data-selected={selected || undefined}>
      <div className="emp-pin__glass" aria-hidden="true" />
      {children}
    </div>
  );
}

function Banner({ pin: { threadId, color } }: { pin: SpotlightPin }) {
  const thread = usePinnedThread(threadId);
  const open = useWorkspace((s) => s.openThread);
  const selected = useWorkspace((s) => s.activeTab === `t:${threadId}`);
  const [editing, setEditing] = useState(false);
  const edits = useWorkspace((s) => s.titleEdits);
  const title = thread ? threadTitle(thread, edits) : thread === null ? "Chat unavailable" : "Loading chat…";
  const content = (label = title) => (
    <>
      <span className="emp-pin__title">{label}</span>
      <ThreadActivity threadId={threadId} thread={thread} />
    </>
  );

  return (
    <PinSurface color={color} selected={selected}>
      <button type="button" className="emp-pin__open" aria-current={selected ? "page" : undefined}
        aria-label={title} title={title} onClick={() => void open(threadId)}>
        {content()}
      </button>
      <button type="button" className="emp-pin__edit" aria-label={`Spotlight options for ${title}`}
        title="Rename, change glass colour or remove from Spotlight" onClick={() => setEditing(true)}>⋯</button>
      {editing && (
        <BannerEditor threadId={threadId} thread={thread} initial={color} close={() => setEditing(false)}>
          {content}
        </BannerEditor>
      )}
    </PinSurface>
  );
}

function BannerEditor({ threadId, thread, initial, close, children }: {
  threadId: string; thread: Thread | null | undefined; initial: string | null; close(): void; children(title?: string): ReactNode;
}) {
  const editor = useTitleEditor(thread);
  const pin = useWorkspace((s) => s.setSpotlight);
  const [color, setColor] = useState(initial);
  const [accent, setAccent] = useState("");
  const preview = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (preview.current) setAccent(getComputedStyle(preview.current).getPropertyValue("--emp-color-accent").trim());
  }, []);
  return (
    <ThreadDialog title="Edit pinned chat" close={close}>
      <form className="emp-thread-editor" ref={preview} onSubmit={async (e) => {
        e.preventDefault();
        if (await editor.save()) {
          pin(threadId, true, color);
          close();
        }
      }}>
        <PinSurface color={color}>
          <div className="emp-pin__open">{children(editor.title || undefined)}</div>
        </PinSurface>
        {editor.field}
        {accent && (
          <>
            <div className="emp-pin-colour">
              <span>Glass colour</span>
              <button type="button" className="emp-link" disabled={!color || editor.saving} onClick={() => setColor(null)}>Reset colour</button>
            </div>
            <ColorWheel label="Glass colour" value={color ?? accent} onChange={setColor} />
          </>
        )}
        <div className="emp-thread-editor__actions">
          <button type="button" className="emp-link" disabled={editor.saving} onClick={() => { close(); pin(threadId, false); }}>Remove from Spotlight</button>
          <span className="emp-row__spacer" />
          <button type="submit" className="emp-button emp-button--primary" disabled={!editor.valid || editor.saving}>Done</button>
        </div>
      </form>
    </ThreadDialog>
  );
}
