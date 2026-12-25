import { useEffect, useState } from "react";
import { errorMessage } from "@emp/client";
import type { RelatedThread, Thread } from "@emp/protocol";
import { MAX_TRANSFER, byteCount, evidenceText, passages, transferText, type Passage, type TransferMode } from "../lib/transfer";
import { useClient, useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import { NEW_DRAFT, isThreadAgent } from "../store/workspace";
import "../styles/transfer.css";

/** A portable text draft, never a provider-native resume or a permission transfer. */
export function Transfer({ thread, review = false, folder = null, close }: {
  thread: Thread; review?: boolean; folder?: string | null; close(): void;
}) {
  const client = useClient();
  const store = useWorkspaceStore();
  const clipboard = useHost().clipboard;
  const agents = useWorkspace((s) => s.agents.data)?.filter(isThreadAgent) ?? [];
  const projects = useWorkspace((s) => s.projects.data);
  const [projectId, setProjectId] = useState<string | null>(null);
  const project = projects?.find((p) => p.id === projectId);
  const [destination, choose] = useState("");
  const other = agents.find((a) => a.harness !== thread.harness) ?? agents.find((a) => a.id !== thread.agentId) ?? agents[0];
  const agent = destination ? agents.find((a) => a.id === destination) : other;
  const [mode, setMode] = useState<TransferMode>(review ? "review" : "continue");
  const [links, setLinks] = useState<RelatedThread[]>([]);
  const [rows, setRows] = useState<Passage[]>([]);
  const [selected, select] = useState<number[]>([]);
  const [first, setFirst] = useState(0);
  const [busy, wait] = useState(true);
  const [goal, purpose] = useState("");
  const [notes, add] = useState("");
  const [evidence, showEvidence] = useState("");
  const [includeEvidence, share] = useState(false);
  const sourceDraft = useWorkspace((s) => s.draftTexts[thread.id] ?? "");
  const [includeDraft, addDraft] = useState(false);
  const [error, fail] = useState("");
  const [copied, copy] = useState(false);
  const [preview, edit] = useState<string | null>(null);
  const picked = rows.filter((r) => selected.includes(r.index));
  const text = preview ?? [
    transferText(mode, picked, goal, notes),
    includeEvidence && evidence,
    includeDraft && sourceDraft && "Current request\n" + sourceDraft,
  ].filter(Boolean).join("\n\n");
  const size = byteCount(text);
  const taken = useWorkspace((s) => !!(s.drafts[NEW_DRAFT]?.length || s.draftTexts[NEW_DRAFT] || s.newThread.sending || s.starting));
  const ready = !!(agent && (picked.length || goal.trim() || (includeDraft && sourceDraft.trim())) && !busy && text.trim());
  const canDraft = ready && size <= MAX_TRANSFER;
  useEffect(() => {
    let disposed = false;
    const s = store.getState();
    if (!s.agents.data) void s.loadAgents();
    if (!s.projects.data) void s.loadProjects();
    void client.request("work.recent", { threadId: thread.id }).then((reports) => {
      if (!disposed) showEvidence(evidenceText(reports));
    }, () => {});
    void client.request("threads.related", { threadId: thread.id }).then((items) => {
      if (!disposed) setLinks(items);
    }, () => {});
    async function load() {
      const threadId = thread.id;
      const [page, scope] = await Promise.all([
        client.request("threads.transcript", { threadId, limit: 60 }),
        client.request("memory.preview", { threadId, agentId: null, projectId: null }),
      ]);
      const tail = page.total <= 60 ? page : await client.request("threads.transcript", { threadId, limit: 60, offset: page.total - 60 });
      if (disposed) return;
      const history = passages(tail.items, tail.offset, true);
      setRows(history);
      select(history.slice(-2).map((r) => r.index));
      setFirst(tail.offset);
      setProjectId(scope.target?.projectId ?? null);
    }
    void load().catch((err) => { if (!disposed) fail(errorMessage(err)); }).finally(() => { if (!disposed) wait(false); });
    return () => { disposed = true; };
  }, [client, thread.id, store]);
  async function earlier() {
    wait(true);
    try {
      const offset = Math.max(0, first - 60);
      const page = await client.request("threads.transcript", { threadId: thread.id, offset, limit: first - offset });
      setRows([...passages(page.items, offset), ...rows]);
      setFirst(offset);
    } catch (err) { fail(errorMessage(err)); }
    finally { wait(false); }
  }
  function draft() {
    const s = store.getState();
    if (!agent || !canDraft || taken || s.draftTexts[NEW_DRAFT] || s.drafts[NEW_DRAFT]?.length || s.starting || s.newThread.sending) return;
    s.setNewThreadOpen(true, agent.id);
    s.setNewThreadModel(null);
    s.setNewThreadEffort(null);
    s.setNewThreadCwd(folder);
    s.setNewThreadProject(folder ? null : project?.id ?? null);
    s.setDraftText(NEW_DRAFT, text);
    s.chooseMemory(NEW_DRAFT, { external: true, skipLearning: true, skipRecall: true,
      handoff: { threadId: thread.id, review: mode === "review" }, originTitle: thread.title });
    close();
  }
  return <div className="emp-thread-editor emp-transfer">
    {links.length > 0 && preview === null && <div className="emp-transfer-related">
      {links.map((link) => <button className="emp-link emp-truncate" key={link.threadId} type="button"
        onClick={() => { close(); void store.getState().openThread(link.threadId); }}>
        {link.source ? "Original" : link.review ? "Review" : "Follow-up"} · {link.harness} · {link.title}
      </button>)}
    </div>}
    <div className="emp-transfer-modes">
      <button className="emp-button" disabled={preview !== null} aria-pressed={mode === "continue"} onClick={() => setMode("continue")}>Continue</button>
      <button className="emp-button" disabled={preview !== null} aria-pressed={mode === "review"} onClick={() => setMode("review")}>Independent review</button>
    </div>
    <label>Destination
      <select className="emp-select" value={agent?.id ?? ""} onChange={(ev) => choose(ev.currentTarget.value)}>
        {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.harness}</option>)}
      </select>
    </label>
    <p>{folder ?? (project ? project.name + " · " + project.rootPath : agent?.cwd ?? "Agent’s default folder")}{agent && " · " + (agent.autonomy === 3 ? "Full access" : "Autonomy " + agent.autonomy + "/3")}.
      {mode === "review" && " Review asks for feedback only. The agent keeps its normal permissions."}</p>
    {preview === null ? <>
      <label>What’s the goal?
        <input className="emp-input" value={goal} maxLength={1000} placeholder="Optional goal" onChange={(ev) => purpose(ev.target.value)} />
      </label>
      <label>Important details
        <textarea rows={2} className="emp-input" value={notes} maxLength={3200} placeholder="Decisions, files, checks, constraints or next steps" onChange={(ev) => add(ev.target.value)} />
      </label>
      {sourceDraft && <label className="emp-transfer-option">
        <input type="checkbox" checked={includeDraft} onChange={(e) => addDraft(e.target.checked)} />
        Include my unsent request in full
      </label>}
      {evidence && <div>
        <label className="emp-transfer-option">
          <input type="checkbox" checked={includeEvidence} onChange={(e) => share(e.target.checked)} />
          Include observed changes and checks
        </label>
        {includeEvidence && <p className="emp-transfer-evidence">{evidence}</p>}
      </div>}
      <div className="emp-memory__headline"><strong>Selected messages · {picked.length}</strong>
        <button type="button" className="emp-link" onClick={() => select([])}>Clear</button>
      </div>
      {busy && <p>Loading conversation…</p>}
      <div className="emp-transfer-list">
        {[...rows].reverse().map((r) => <label key={r.index}>
          <input type="checkbox" checked={selected.includes(r.index)}
            onChange={() => select(selected.includes(r.index) ? selected.filter((x) => x !== r.index) : [...selected, r.index])} />
          <span><strong>{r.role === "user" ? "You" : thread.harness}{r.clipped ? " · excerpt" : ""}</strong>{r.text}</span>
        </label>)}
        {first > 0 && <button type="button" disabled={busy} className="emp-link" onClick={() => void earlier()}>Earlier messages</button>}
      </div>
      <p>Only the selected messages and your notes go into a new draft. Files, tool logs, hidden reasoning and session settings stay behind. The original chat stays open.</p>
    </> : <>
      <label>Editable message
        <textarea className="emp-input" autoFocus rows={10} value={preview} onChange={(ev) => { copy(false); edit(ev.target.value); }} />
      </label>
      <p>Preferences are off for this draft. Review it in New thread before sending. EMP will link both chats on this Mac.</p>
    </>}
    {taken && <p>New thread has a draft already. You can copy this message without replacing it.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="emp-memory__actions">
      <span role={size > MAX_TRANSFER ? "alert" : undefined}>{Math.ceil(size / 1024 * 10) / 10} / 16 KB</span>
      {preview === null ? <button className="emp-button emp-button--primary" disabled={!ready}
        onClick={() => { edit(text); copy(false); }}>Preview message</button> : <>
        <button className="emp-link" onClick={() => edit(null)}>Back</button>
        {clipboard && <button className="emp-button" onClick={() => void clipboard.write(text).then(() => copy(true), (err) => fail(errorMessage(err)))}>
          {copied ? "Copied" : "Copy"}</button>}
        <button className="emp-button emp-button--primary" disabled={!canDraft || taken || (!!projectId && !project)} onClick={draft}>Create draft</button>
      </>}
    </div>
  </div>;
}
