import { useLayoutEffect, useRef, useState } from "react";
import type { Thread } from "@emp/protocol";
import { ErrorState, LoadingState } from "../components/common";
import { IconBookmark, IconPlus, IconSearch } from "../components/icons";
import { ThreadActivity } from "../components/ThreadActivity";
import { ThreadPicker } from "../components/ThreadPicker";
import { useWorkspace } from "../store/context";
import { visible } from "../store/settings";
import { threadTitle } from "../store/threadTitles";
import "../styles/saved.css";

function searchKey(title: string) {
  return title.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function SavedThreads() {
  const saved = useWorkspace((s) => s.savedThreads);
  const open = useWorkspace((s) => s.openThread);
  const load = useWorkspace((s) => s.loadSavedThreads);
  const edit = useWorkspace((s) => s.setThreadEditor);
  const edits = useWorkspace((s) => s.titleEdits);
  const showSearch = useWorkspace((s) => visible(s.settings, "search"));
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const first = saved.data?.[0]?.id;
  const filter = showSearch ? searchKey(query.trim()) : "";
  const items = (saved.data ?? []).map((thread) => ({ thread, title: threadTitle(thread, edits) }))
    .filter(({ title }) => !filter || searchKey(title).includes(filter));
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [first, filter]);

  return (
    <section className="emp-saved" aria-label="Saved threads">
      {first && showSearch && (
        <label className="emp-sb-search">
          <IconSearch />
          <input type="search" className="emp-sb-search__input" aria-label="Search saved threads"
            placeholder="Search saved threads…" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && items[0]) {
                e.preventDefault();
                void open(items[0].thread.id);
              } else if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }} />
        </label>
      )}
      <header className="emp-label">
        <span className="emp-dither" aria-hidden="true" />Saved threads
        <span className="emp-row__spacer" />
        {first && <button type="button" className="emp-icon-button" aria-label="Save a thread" title="Save a thread"
          onClick={() => setAdding(true)}><IconPlus /></button>}
      </header>
      <div className="emp-sb-scroll" ref={list}>
        {saved.error && <ErrorState message={saved.error} onRetry={() => void load()} />}
        {!saved.data && !saved.error && <LoadingState label="Loading saved threads…" />}
        {saved.data && !first && !saved.error && (
          <div className="emp-saved__empty">
            <IconBookmark />
            <strong>No saved threads yet</strong>
            <p>Save a conversation here to pick up where you left off.</p>
            <button type="button" className="emp-button" onClick={() => setAdding(true)}><IconPlus />Save a thread</button>
          </div>
        )}
        {first && !items.length && <p className="emp-sb-note" role="status">No matching saved threads</p>}
        <div className="emp-saved__grid">
          {items.map(({ thread, title }) => <SavedTile key={thread.id} thread={thread} title={title} />)}
        </div>
      </div>
      {adding && <ThreadPicker purpose="save" close={() => setAdding(false)} onPick={(thread) => {
        setQuery("");
        edit({ thread, mode: "save" });
      }} />}
    </section>
  );
}

function SavedTile({ thread, title }: { thread: Thread; title: string }) {
  const open = useWorkspace((s) => s.openThread);
  const edit = useWorkspace((s) => s.setThreadEditor);
  const selected = useWorkspace((s) => s.activeTab === `t:${thread.id}`);

  return (
    <div className="emp-saved__tile">
      <button type="button" className="emp-saved__open" aria-current={selected ? "page" : undefined}
        aria-label={title} title={title} onClick={() => void open(thread.id)}>
        <span className="emp-saved__title">{title}</span>
        <ThreadActivity threadId={thread.id} thread={thread} tile />
      </button>
      <button type="button" className="emp-saved__edit" title="Edit saved thread"
        aria-label={`Saved options for ${title}`} onClick={() => edit({ thread, mode: "editSaved" })}>⋯</button>
    </div>
  );
}
