import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Note, NoteSummary } from "@emp/protocol";
import { EmptyState, ErrorState, LoadingState } from "../components/common";
import { ConfirmButton, Segmented, Switch } from "../components/controls";
import { IconChat, IconChevronRight, IconNotes, IconPlus } from "../components/icons";
import { useNoteWriting } from "../components/NoteWriting";
import { NotePreview } from "../components/Markdown";
import { NoteSearch, useNoteIndex } from "../components/NotePicker";
import { ThreadDialog } from "../components/ThreadDialog";
import { checklistLine, continueList } from "../lib/noteTasks";
import { formatDateTime, formatRelative } from "../lib/time";
import { useWorkspace, useWorkspaceStore } from "../store/context";
import { indexNotes, noteTitle, type NoteIndex } from "../store/notebook";
import { NEW_DRAFT } from "../store/workspace";

function count(n: number) {
  return n === 1 ? "1 subnote" : n + " subnotes";
}

function Cards({ items, index, paths = false }: { items: NoteSummary[]; index: NoteIndex; paths?: boolean }) {
  const book = useWorkspace((s) => s.notebook);
  const now = useWorkspace((s) => s.now);
  const blocked = useStore(book.state, (s) => s.busy || !!s.saveError);
  return <div className="emp-notes-grid">
    {items.map((n) => {
      const children = index.children.get(n.id)?.length ?? 0;
      const path = paths && index.path(n.parentId).map(noteTitle).join(" / ");
      const summary = [book.hasDraft(n.id) && "Draft pending", n.preview.trim()].filter(Boolean).join(" · ");
      return <button type="button" className="emp-note-card" key={n.id} disabled={blocked} aria-label={noteTitle(n)}
        title={path ? path + " / " + noteTitle(n) : noteTitle(n)} onClick={() => void book.open(n.id)}>
        {path && <small className="emp-truncate">{path}</small>}
        <strong>{noteTitle(n)}</strong>
        <span>{summary || (children ? "" : "Empty note")}</span>
        <small>
          <time title={formatDateTime(n.updatedAt)}>{formatRelative(n.updatedAt, now)}</time>
          {n.suki && <span>Suki can read</span>}
          {!!children && <span><IconNotes />{count(children)}</span>}
        </small>
      </button>;
    })}
  </div>;
}

export function Notes() {
  const book = useWorkspace((s) => s.notebook);
  const { note, error, query, busy } = useStore(book.state);
  const search = (value: string) => book.state.setState({ query: value });
  const list = useNoteIndex(note ? "" : query);
  const searching = !!query.trim();
  const items = searching ? list.items : list.index?.children.get(null) ?? [];
  useEffect(() => {
    void book.restore();
    return book.leave;
  }, [book]);
  useEffect(() => { if (list.index) void book.refresh(list.index); }, [book, list.index]);
  const create = <button type="button" className="emp-button emp-button--primary" data-orion-ui="button"
    disabled={busy || !list.index} onClick={() => { search(""); void book.create(null); }}>
    <IconPlus />New note
  </button>;
  const empty = list.index?.all.length === 0;
  return <section className="emp-page emp-notes" aria-label="Notes" data-orion-ui="panel"
    onKeyDown={(e) => {
      if (note && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void book.flush();
      }
    }}>
    {error && <ErrorState message={error} />}
    {list.error && <ErrorState message={list.error} onRetry={list.retry} />}
    {note ? <Editor key={note.id} note={note} index={list.index ?? indexNotes([])} /> : <>
      <div className="emp-toolbar emp-toolbar--page" data-orion-ui="toolbar">
        <div className="emp-toolbar__row">
          <h2 className="emp-heading emp-heading--lg" data-orion-ui="title">Notes</h2>
          <span className="emp-row__spacer" />
          {!empty && <><NoteSearch value={query} change={search} />{create}</>}
        </div>
      </div>
      <div className="emp-page__body">
        {empty ? <div className="emp-notes-empty">
          <IconNotes />
          <h3>No notes yet</h3>
          <p>Write down an idea, then add subnotes as it grows.</p>
          {create}
        </div> : !items || !list.index ? !list.error && <LoadingState label="Loading notes…" /> :
          items.length ? <Cards items={items} index={list.index} paths={searching} /> :
          <EmptyState title="No matching notes"><button type="button" className="emp-link" onClick={() => search("")}>Clear search</button></EmptyState>}
      </div>
    </>}
  </section>;
}

function Options({ note, index, close }: { note: Note; index: NoteIndex; close(): void }) {
  const book = useWorkspace((s) => s.notebook);
  const { busy, saveError } = useStore(book.state);
  const children = index.children.get(note.id) ?? [];
  const locations = index.all.flatMap((n) => {
    const path = index.path(n.id);
    return path.some((a) => a.id === note.id) ? [] : [{ id: n.id, label: path.map(noteTitle).join(" / ") }];
  }).sort((a, b) => a.label.localeCompare(b.label));
  return <ThreadDialog title="Note options" close={close}>
    <div className="emp-thread-editor emp-memory">
      <label className="emp-memory__switch">Let Suki read
        <Switch checked={note.suki} disabled={busy || !!saveError} label="Let Suki read"
          onChange={(suki) => { book.edit({ suki }); void book.flush(); }} />
      </label>
      <p>Suki can find and read this note on request. Subnotes have their own settings.</p>
      <label className="emp-note-location">Move to
        <select className="emp-select" aria-label="Move to" value={note.parentId ?? ""} disabled={busy || !!saveError}
          onChange={(e) => { book.edit({ parentId: e.target.value || null }); void book.flush(); }}>
          <option value="">Top level</option>
          {locations.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
        </select>
      </label>
      {!!children.length && <p>Deleting this note moves its {count(children.length)} up one level.</p>}
      {saveError && <p role="alert">{saveError}</p>}
      <div className="emp-thread-editor__actions">
        <ConfirmButton className="emp-button" label="Delete note" confirm="Confirm delete"
          disabled={busy || !!saveError} onConfirm={() => { close(); void book.remove(); }} />
        <span className="emp-row__spacer" />
        <button type="button" className="emp-button emp-button--primary" onClick={close}>Done</button>
      </div>
    </div>
  </ThreadDialog>;
}

function Editor({ note, index }: { note: Note; index: NoteIndex }) {
  const store = useWorkspaceStore();
  const book = useWorkspace((s) => s.notebook);
  const { busy, dirty, saving, saveError } = useStore(book.state);
  const [options, showOptions] = useState(false);
  const [mode, changeMode] = useState<"write" | "read">("write");
  const area = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const path = index.path(note.parentId);
  const children = index.children.get(note.id) ?? [];
  const writing = useNoteWriting(note, busy || !!saveError || options);
  const blocked = busy || !!saveError || writing.active;
  useLayoutEffect(() => {
    if (!note.title && !note.body) title.current?.focus({ preventScroll: true });
  }, [note.id]);
  async function attach() {
    if (!await book.flush()) return;
    const current = book.state.getState().note;
    const s = store.getState();
    if (current?.id !== note.id || s.activeTab !== "page:notes" || book.state.getState().dirty) return;
    const notes = (s.memoryChoices[NEW_DRAFT]?.notes ?? []).filter((n) => n.id !== current.id);
    if (notes.length >= 3 || s.newThread.sending) {
      book.state.setState({ error: s.newThread.sending ? "Wait for the new chat to start." : "Remove a note from the new chat first. You can attach up to three." });
      return;
    }
    s.setNewThreadOpen(true);
    s.chooseMemory(NEW_DRAFT, { notes: [...notes, { id: current.id, title: current.title, version: current.version }] });
  }

  function editBody({ body, cursor }: { body: string; cursor: number }) {
    book.edit({ body });
    const el = area.current!;
    el.focus();
    // Position the caret after React commits the controlled value.
    queueMicrotask(() => el.setSelectionRange(cursor, cursor));
  }
  return <>
    <div className="emp-toolbar emp-toolbar--page" data-orion-ui="toolbar">
      <div className="emp-toolbar__row">
        <nav className="emp-note-path" aria-label="Note path">
          <button type="button" disabled={blocked} onClick={() => void book.open(null)}>Notes</button>
          {path.map((n) => <button type="button" key={n.id} disabled={blocked} title={noteTitle(n)}
            onClick={() => void book.open(n.id)}><IconChevronRight /><span className="emp-truncate">{noteTitle(n)}</span></button>)}
        </nav>
        <span className="emp-row__spacer" />
        <span role="status" className="emp-note-status" title={writing.scratch ? "Your writing draft is held in this window until you add or apply it." : undefined}>
          {saveError ? "Unsaved" : dirty || saving ? "Saving…" : writing.scratch ? "Draft pending" : "Saved"}
        </span>
        <button type="button" className="emp-button" disabled={blocked} onClick={() => void book.create(note.id)}>
          <IconPlus />New subnote
        </button>
        <button type="button" className="emp-icon-button" aria-label="Note options" title="Note options" disabled={busy || !index.byId.has(note.id)} onClick={() => showOptions(true)}>•••</button>
      </div>
      {saveError && <div className="emp-note-recover" role="alert">
        <span>{saveError}</span>
        <button type="button" className="emp-button" disabled={busy} onClick={() => void book.flush()}>Retry save</button>
        <button type="button" className="emp-button" disabled={busy} onClick={() => void book.saveCopy()}>Save as copy</button>
        <ConfirmButton className="emp-button" label="Discard draft" confirm="Confirm discard" disabled={busy} onConfirm={() => void book.discard()} />
      </div>}
    </div>
    <div className="emp-page__body">
      <div className="emp-note-paper" onKeyDownCapture={writing.onKeyDownCapture}>
        <input ref={title} className="emp-note-title" aria-label="Note title" placeholder="Untitled" value={note.title}
          readOnly={busy} maxLength={240} onChange={(e) => book.edit({ title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            changeMode("write");
            queueMicrotask(() => area.current?.focus());
          }} />
        <div className="emp-note-actions">
          <Segmented<"write" | "read"> label="Note view" value={mode} options={[[ "write", "Write" ], [ "read", "Preview" ]]} onChange={changeMode} />
          {mode === "write" && <button type="button" className="emp-button emp-button--ghost" onClick={() => editBody(checklistLine(note.body, area.current!.selectionStart))}
            title="Add or check a task on this line" disabled={busy}>Checklist</button>}
          {writing.controls}
          <div className="emp-note-sharing">
            {note.suki && <button type="button" className="emp-link" onClick={() => showOptions(true)}>Suki can read</button>}
            <button type="button" className="emp-button emp-button--ghost" disabled={blocked} title="Attach only this note to a new chat" onClick={() => void attach()}>
              <IconChat />Use in chat
            </button>
          </div>
        </div>
        {writing.panel}
        {mode === "write" ? <textarea ref={area} rows={6} className="emp-note-text" aria-label="Note body"
          readOnly={busy} value={note.body} onChange={(e) => book.edit({ body: e.target.value })} onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || busy) return;
            const { selectionStart, selectionEnd } = e.currentTarget;
            if (selectionStart !== selectionEnd) return;
            const next = continueList(note.body, selectionStart);
            if (next) { e.preventDefault(); editBody(next); }
          }}
          placeholder="Start writing… Markdown works here." /> :
          <NotePreview text={note.body} change={(body) => book.edit({ body })} />}
        {!!children.length && <section className="emp-block emp-subnotes">
          <h3 className="emp-subheading">Subnotes</h3>
          <Cards items={children} index={index} />
        </section>}
      </div>
    </div>
    {options && <Options note={note} index={index} close={() => showOptions(false)} />}
  </>;
}
