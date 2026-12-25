import { useEffect, useState } from "react";
import { errorMessage } from "@emp/client";
import type { CodeExcerpt, CodeMatches, MemoryTarget, TurnReport } from "@emp/protocol";
import { useClient, useWorkspaceStore } from "../store/context";
import { formatDateTime } from "../lib/time";
import { byteCount, changedFiles } from "../lib/transfer";
import { explicitCode, referencesFor, type MemoryChoice } from "../lib/memory";
import "../styles/tools.css";

function bytes(count: number) {
  return count < 1024 ? count + " B" : (count / 1024).toFixed(1) + " KiB";
}

/** Only a deliberate path with a line number or named symbol can supply a reference
 * automatically. No searching on generic prose, crosses between folders or pasted drafts. */
export function useProjectReferences(target: MemoryTarget | null, text: string, choice: MemoryChoice) {
  const client = useClient();
  const query = !target?.projectId || choice.external ? null : explicitCode(text);
  const key = query && JSON.stringify([target, query]);
  const [result, update] = useState<{ key: string; match: CodeExcerpt }>();
  useEffect(() => {
    if (!key || !query || !target) return;
    let current = true;
    const timer = setTimeout(() => {
      void client.request("code.lookup", { target, query }).then((r) => {
        const match = r.matches[0];
        if (current && r.matches.length === 1 && match && (!query.includes("#") || match.declaration))
          update({ key, match });
      }, () => {});
    }, 440);
    return () => { current = false; clearTimeout(timer); };
  }, [client, key]);
  return referencesFor(target, choice, key && result?.key === key ? result.match : undefined);
}

type Props = {
  target: MemoryTarget;
  references: CodeExcerpt[];
  set(patch: MemoryChoice): void;
};

function Piece({ part }: { part: CodeExcerpt }) {
  return <details className="emp-code-piece">
    <summary>{part.source.path} · {part.start}–{part.end} · {bytes(byteCount(part.text))}</summary>
    <pre>{part.text}</pre>
  </details>;
}

export function ProjectTools({ target, references, set }: Props) {
  const client = useClient();
  const [query, edit] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [result, update] = useState<CodeMatches>();
  async function search(input: string) {
    if (!input.trim() || busy) return;
    wait(true);
    fail("");
    update(undefined);
    try { update(await client.request("code.lookup", { target, query: input.trim() })); }
    catch (err) { fail(errorMessage(err)); }
    finally { wait(false); }
  }
  const includes = (part: CodeExcerpt) => references.some(({ source }) => source.path === part.source.path && source.line === part.source.line);
  return <div className="emp-memory emp-tools">
    <strong>Project code · {references.length} / 3</strong>
    <p>Select a short excerpt to send. EMP checks the saved file again at delivery. You can also type @src/view.ts:42 in a message.</p>
    {references.map((part) => <div key={part.source.path + part.source.line} className="emp-code-choice">
      <Piece part={part} />
      <button type="button" className="emp-link" onClick={() => {
        set({ references: references.filter((x) => x !== part), skipAutoCode: true });
      }}>Remove</button>
    </div>)}
    <form className="emp-code-find" onSubmit={(ev) => { ev.preventDefault(); void search(query); }}>
      <input autoFocus type="search" aria-label="Find project code" className="emp-input" placeholder="Symbol, path:line or path#symbol"
        value={query} onChange={(ev) => edit(ev.target.value)} maxLength={512} />
      <button type="submit" className="emp-button" disabled={busy || !query.trim()}>{busy ? "Finding…" : "Find"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && !result.matches.length && <p>No match in the source files searched.</p>}
    {result?.limited && <p>The search reached a limit or skipped unavailable files. Use a specific path to narrow it.</p>}
    {result?.matches.map((part) => <div key={part.source.path} className="emp-code-choice">
      <div>
        <span>{part.declaration ? "Likely declaration" : "Source"} · Line {part.source.line}</span>
        <Piece part={part} />
      </div>
      <button type="button" className="emp-link" disabled={includes(part) || references.length >= 3}
        onClick={() => set({ references: [...references, part] })}>{includes(part) ? "Added" : "Add"}</button>
    </div>)}
  </div>;
}

export function Report({ data, comment }: { data: TurnReport; comment?(text: string): void }) {
  const [file, choose] = useState("");
  const [notes, edit] = useState<Record<string, string>>({});
  const note = notes[file] ?? "";
  const files = data.changes ? changedFiles(data.changes) : [];
  const commented = files.filter((f) => notes[f.path]?.trim());
  return <div className="emp-work-report">
    <span>{formatDateTime(data.at)} · {data.stopped ? "Stopped" : data.failed ? "Reply failed" : "Reply finished"}</span>
    <p>{bytes(data.inputBytes)} message · {bytes(data.contextBytes)} of {bytes(data.contextLimit)} added by EMP
      {data.attachments > 0 && " · " + data.attachments + " attached"}</p>
    {data.dispatches != null && <p>{data.dispatches} of {data.dispatchLimit} worker messages used</p>}
    {data.preferences > 0 && <p>{data.preferences} {data.preferences === 1 ? "memory" : "memories"} shared</p>}
    {data.references.map((r) => <span key={r.path + r.line + r.revision}>{r.path} · line {r.line} · {r.revision.slice(0, 10)}</span>)}
    {data.changes && (data.changes.total > 0 ? <details className="emp-work-files">
      <summary>{data.changes.total} source {data.changes.total === 1 ? "file" : "files"} changed during this turn</summary>
      <p>Includes any concurrent edits. Based on file metadata.</p>
      {files.map((f) => <div className="emp-work-check" key={f.path}>
        <span>{f.status} · {f.path}</span>
        {comment && <button className="emp-link" type="button" aria-expanded={file === f.path}
          onClick={() => choose(file === f.path ? "" : f.path)}>{file === f.path ? "Hide comment" : notes[f.path]?.trim() ? "Edit comment" : "Comment"}</button>}
      </div>)}
      {files.length < data.changes.total && <p>Showing the first {files.length} files.</p>}
      {comment && file && <form className="emp-work-comment" onSubmit={(ev) => {
        ev.preventDefault();
        if (commented.length) comment(commented.map((f) =>
          "Regarding " + f.path + " from the turn on " + formatDateTime(data.at) + "\n" + notes[f.path]!.trim()
        ).join("\n\n"));
      }}>
        <label>{file}
          <textarea autoFocus className="emp-input" value={note} placeholder="What would you like to change?"
            onChange={(ev) => edit({ ...notes, [file]: ev.target.value })} />
        </label>
        <button type="submit" className="emp-button" disabled={!commented.length}>
          {commented.length > 1 ? "Add " + commented.length + " comments to draft" : "Add to draft"}
        </button>
      </form>}
    </details> : <p>No source changes observed.</p>)}
    {data.repeatedFailures >= 3 && <strong>EMP requested a stop after three identical tool failures.</strong>}
    {!data.checks.length && <p>No check observed.</p>}
    {data.checks.map((check, i) => <div key={i} className="emp-work-check">
      <code>{check.label}</code>
      <span data-state={check.freshness === "stale" ? "stale" : check.result}>
        {check.freshness === "stale" ? "Stale · was " + check.result : check.result === "unknown" ? "No result" :
          (check.result === "failed" ? "Failed" : "Passed") + (check.freshness === "current" ? " · current" : " · freshness unknown")}
      </span>
    </div>)}
  </div>;
}

export function Reports({ threadId, close }: { threadId: string; close(): void }) {
  const store = useWorkspaceStore();
  const comment = (text: string) => {
    const s = store.getState();
    s.setDraftText(threadId, [s.draftTexts[threadId], text].filter(Boolean).join("\n\n"));
    s.chooseMemory(threadId, { external: true });
    close();
  };
  const client = useClient();
  const [data, set] = useState<TurnReport[]>([]);
  const [error, fail] = useState("");
  const [revision, bump] = useState(0);
  useEffect(() => {
    let current = true;
    let version = 0;
    const refresh = () => {
      const seq = ++version;
      void client.request("work.recent", { threadId }).then((reports) => {
        if (current && version === seq) { set(reports); fail(""); }
      }, (err) => { if (current && version === seq) fail(errorMessage(err)); });
    };
    refresh();
    const off = client.on("thread.event", (ev) => { if (ev.type === "transcriptChanged" && ev.threadId === threadId) refresh(); });
    return () => { current = false; off(); };
  }, [client, threadId, revision]);
  return <div className="emp-memory emp-tools">
    <div className="emp-memory__headline"><strong>Checks and requests</strong>
      <button className="emp-link" onClick={() => bump(revision + 1)}>Refresh</button>
    </div>
    {error ? <p role="alert">{error}</p> : !data.length ? <p>No completed turns recorded by this version of EMP.</p> : <>
      <p>Checks come from recognized commands reported by the agent’s tools. Freshness compares saved source files at check time and on refresh. Message sizes exclude attachment contents and the agent’s own context.</p>
      {data.map((d) => <Report key={d.id} data={d} comment={comment} />)}
    </>}
  </div>;
}
