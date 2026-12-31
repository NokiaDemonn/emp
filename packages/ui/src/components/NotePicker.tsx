import { useEffect, useMemo, useState } from "react";
import type { NoteSummary } from "@emp/protocol";
import type { MemoryChoice } from "../lib/memory";
import { useClient, useWorkspace } from "../store/context";
import { indexNotes, noteError, noteTitle } from "../store/notebook";
import { ErrorState, LoadingState } from "./common";
import { IconSearch } from "./icons";
import "../styles/notes.css";

/** Keep the full index for breadcrumb navigation. Search in the daemon, including
 * body text beyond the preview, and ignore out-of-order responses. */
export function useNoteIndex(query: string) {
  const client = useClient();
  const ready = useWorkspace((s) => s.connection.state === "ready");
  const [all, setAll] = useState<NoteSummary[]>();
  const index = useMemo(() => all && indexNotes(all), [all]);
  const [matches, setMatches] = useState<{ key: string; revision: number; items: NoteSummary[] }>();
  const [error, fail] = useState("");
  const [revision, invalidate] = useState(0);
  const retry = () => invalidate((r) => r + 1);
  const needle = query.trim();
  useEffect(() => client.on("notes.changed", retry), [client]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    fail("");
    void client.request("notes.list", { query: "" }).then(
      (items) => { if (active) setAll(items); },
      (e) => { if (active) fail(noteError(e)); },
    );
    return () => { active = false; };
  }, [client, revision, ready]);
  useEffect(() => {
    if (!needle || !ready) return;
    let active = true;
    const timer = setTimeout(() => {
      void client.request("notes.list", { query: needle }).then(
        (items) => { if (active) setMatches({ key: needle, revision, items }); },
        (e) => { if (active) fail(noteError(e)); },
      );
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [client, needle, revision, ready]);
  return { index, items: needle ? (matches?.key === needle && matches.revision === revision ? matches.items : undefined) : all, error, retry };
}

export function NoteSearch({ value, change }: { value: string; change(value: string): void }) {
  return <label className="emp-notes-search">
    <IconSearch />
    <input type="search" placeholder="Search notes" aria-label="Search notes" value={value}
      onChange={(e) => change(e.target.value)} data-orion-ui="input" />
  </label>;
}

export function NotePicker({ choice, set }: { choice: MemoryChoice; set(patch: MemoryChoice): void }) {
  const [query, search] = useState("");
  const { items, index, error, retry } = useNoteIndex(query);
  const selected = choice.notes ?? [];
  const remove = (id: string) => set({ notes: selected.filter((n) => n.id !== id) });
  return <div className="emp-memory emp-notes-picker">
    <p>Send the full text of up to three notes with this message. Select subnotes separately.</p>
    {selected.map((n) => <div className="emp-code-choice" key={n.id}>
      <strong className="emp-truncate">{noteTitle(n)}</strong>
      {index && index.byId.get(n.id)?.version !== n.version && <span role="alert">Changed or deleted</span>}
      <button type="button" className="emp-link" onClick={() => remove(n.id)}>Remove</button>
    </div>)}
    <NoteSearch value={query} change={search} />
    {error ? <ErrorState message={error} onRetry={retry} /> : !items || !index ? <LoadingState /> :
      !items.length ? <p>{query.trim() ? "No matching notes." : "Create a note in the Notes section first."}</p> :
      items.map((n) => {
        const added = selected.find((s) => s.id === n.id);
        const path = index.path(n.parentId).map(noteTitle).join(" / ");
        return <label key={n.id} className="emp-note-choice">
          <input type="checkbox" checked={added?.version === n.version} disabled={!added && selected.length === 3}
            onChange={(e) => {
              if (!e.target.checked) remove(n.id);
              else set({ notes: [...selected.filter((s) => s.id !== n.id), { id: n.id, version: n.version, title: n.title }] });
            }} />
          <span>
            {path && <small className="emp-truncate">{path}</small>}
            <strong>{noteTitle(n)}</strong>
            <span className="emp-truncate">{n.preview}</span>
          </span>
        </label>;
      })}
  </div>;
}
