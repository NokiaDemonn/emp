import { useEffect, useMemo, useRef, useState } from "react";
import type { Thread } from "@emp/protocol";
import { useWorkspace } from "../store/context";
import { threadTitle } from "../store/threadTitles";
import { ThreadDialog } from "./ThreadDialog";

/** Search the index independently of the sidebar's filters and loaded page. */
export function ThreadPicker({ purpose, close, onPick }: {
  purpose: "pin" | "save"; close(): void; onPick(thread: Thread): void;
}) {
  const list = useWorkspace((s) => s.listThreads);
  const edits = useWorkspace((s) => s.titleEdits);
  const pins = useWorkspace((s) => s.spotlight);
  const saved = useWorkspace((s) => s.savedThreads.data);
  const exclude = useMemo(() => new Set(purpose === "pin"
    ? pins.map((p) => p.threadId) : saved?.map((t) => t.id)), [purpose, pins, saved]);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ items: Thread[]; next: number | null } | null>(null);
  const results = page?.items.filter((t) => !exclude.has(t.id));
  const [failed, setFailed] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    search.current?.focus();
  }, []);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      list({ query: query.trim() || undefined, coordinator: false, offset, limit: 50 + (offset ? 0 : exclude.size) }).then(
        ({ items, total }) => {
          if (!alive) return;
          setFailed(false);
          const next = items.length && offset + items.length < total ? offset + items.length : null;
          setPage((prev) => {
            if (!prev || offset === 0) return { items, next };
            // A reply can move a chat between pages while the picker is open.
            const rows = new Map(prev.items.map((t) => [t.id, t]));
            for (const t of items) rows.set(t.id, t);
            return { items: [...rows.values()], next };
          });
        },
        () => { if (alive) setFailed(true); },
      );
    }, query && !offset ? 200 : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, offset, list, exclude.size, edits]);
  const choose = (thread: Thread) => { close(); onPick(thread); };
  return (
    <ThreadDialog title={purpose === "pin" ? "Pin to Spotlight" : "Save a thread"} close={close}>
      <div className="emp-thread-picker">
        <input type="search" ref={search} className="emp-input" aria-label="Search chats" placeholder="Search chats…"
          value={query} onChange={(e) => { setPage(null); setOffset(0); setFailed(false); setQuery(e.target.value); }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results?.[0] && !e.nativeEvent.isComposing) {
              e.preventDefault();
              choose(results[0]);
            }
          }} />
        <div className="emp-thread-picker__results">
          {results?.map((t) => (
            <button type="button" className="emp-menu__item" key={t.id} onClick={() => choose(t)}>
              <span className="emp-menu__label emp-truncate">{threadTitle(t, edits)}</span>
              <span className="emp-menu__detail">{t.harness}</span>
            </button>
          ))}
          {failed ? <p role="alert">Couldn’t load chats.</p>
            : !page || page.next === offset ? <p role="status">Loading…</p>
            : page.next !== null ? <button type="button" className="emp-menu__item"
                onClick={() => setOffset(page.next!)}>Show older chats</button>
            : !results?.length && <p role="status">No more matching chats</p>}
        </div>
      </div>
    </ThreadDialog>
  );
}
