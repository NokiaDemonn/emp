import { useEffect, useState } from "react";
import { errorMessage } from "@emp/client";
import type { MemoryEdit, MemoryEntry, MemoryLibrary, MemoryRevision, MemoryScope, MemoryTarget } from "@emp/protocol";
import { useClient, useWorkspace, useWorkspaceStore } from "../store/context";
import { memoryTurn, recall, type MemoryChoice } from "../lib/memory";
import { ProjectComparisons } from "./Assignments";
import { ThreadDialog } from "./ThreadDialog";
import { ExportSkill, SkillEditor, SkillText, type SkillDraft } from "./SkillEditor";
import { ConfirmButton, Switch } from "./controls";
import { ProjectTools, Reports, useProjectReferences } from "./ProjectTools";
import { IconClose, IconMemory, IconNotes } from "./icons";
import { NotePicker } from "./NotePicker";
import { noteTitle } from "../store/notebook";
import "../styles/memory.css";

function useLibrary(target: MemoryTarget | null, enabled = true) {
  const client = useClient();
  const identity = JSON.stringify(target);
  const [value, set] = useState<{ key: string; library?: MemoryLibrary; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    let seq = 0;
    let active = true;
    const refresh = () => {
      const id = ++seq;
      const fetchLibrary = target ? client.request("memory.preview", target) : client.request("memory.list");
      void fetchLibrary.then(
        (library) => { if (active && id === seq) set({ key: identity, library: { ...library, entries: library.entries.filter((e) => e.scope.kind !== "design") } }); },
        (err: unknown) => { if (active && id === seq) set({ key: identity, error: errorMessage(err) }); },
      );
    };
    refresh();
    const off = client.on("memory.changed", refresh);
    const reconnect = client.onStateChange(() => refresh());
    return () => { active = false; off(); reconnect(); };
  }, [identity, enabled, client]);
  return enabled && value?.key === identity ? value : undefined;
}

function useScopes(target: MemoryTarget | null) {
  const projects = useWorkspace((s) => s.projects.data);
  const agents = useWorkspace((s) => s.agents.data);
  const scopes: { name: string; scope: MemoryScope }[] = [];
  for (const p of projects ?? []) {
    if (!target || p.id === target.projectId) scopes.push({ name: "Project · " + p.name + " · " + p.rootPath, scope: { kind: "project", id: p.id } });
  }
  for (const a of agents ?? []) {
    if (!a.coordinator && (!target || a.id === target.agentId)) scopes.push({ name: a.name + " · all projects", scope: { kind: "agent", id: a.id } });
  }
  scopes.push({ name: "Personal · all agents and projects", scope: { kind: "personal" } });
  return scopes;
}

function id(scope: MemoryScope) {
  return scope.kind === "personal" ? scope.kind : scope.kind + "/" + scope.id;
}

type Preview = { choice: MemoryChoice; set(patch: MemoryChoice): void; selected: string[]; recipient: string; close(): void };

function PastVersions({ entry, restore }: { entry: MemoryEntry; restore(revision: MemoryRevision): void }) {
  const client = useClient();
  const [versions, set] = useState<MemoryRevision[]>();
  const [error, fail] = useState("");
  async function load() {
    try { set(await client.request("memory.history", { version: entry.version })); }
    catch (e) { fail(errorMessage(e)); }
  }
  return <details className="emp-memory__history" onToggle={(e) => {
    if (e.currentTarget.open && !versions) { fail(""); void load(); }
  }}>
    <summary>History</summary>
    {!versions?.length && <p>{error || (versions ? "No earlier versions in this scope." : "Loading…")}</p>}
    {versions?.map(({ text, at, skill }, i) => <div key={i}>
      {skill ? <SkillText skill={skill} /> : <span>{text}</span>}
      <div className="emp-memory__actions">
        <small>{new Date(at).toLocaleString()}</small>
        <button className="emp-link" type="button" onClick={() => restore({ text, at, ...(skill ? { skill } : {}) })}>Review this version</button>
      </div>
    </div>)}
  </details>;
}

function MemoryPanel({ library, preview }: { library: MemoryLibrary; preview?: Preview }) {
  const client = useClient();
  const store = useWorkspaceStore();
  const scopes = useScopes(library.target);
  const places = scopes.filter(({ scope }) => scope.kind === "project")
    .map((item) => ({ ...item, key: id(item.scope) }));
  const [writing, compose] = useState<SkillDraft>();
  const [draft, edit] = useState<{ key: string; text: string; version?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [query, search] = useState("");
  const { policy, target, delivered } = library;
  const rows = library.entries.filter((entry) => entry.text.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(!!b.conflictsWith || !!b.skill?.pending) - Number(!!a.conflictsWith || !!a.skill?.pending));
  const editEntry = (entry: MemoryEntry, text: string) => {
    fail("");
    compose(undefined);
    edit({ text, version: entry.version, key: id(entry.scope) });
  };
  const scopeName = (scope: MemoryScope) => scopes.find((x) => id(x.scope) === id(scope))?.name ??
    (scope.kind === "design" ? "Archived preference" : "Unavailable " + scope.kind);
  const toggle = (entry: MemoryEntry, on: boolean) => {
    if (!preview) return;
    const v = entry.version;
    const omit = (preview.choice.omitted ?? []).filter((x) => x !== v);
    const added = (preview.choice.added ?? []).filter((x) => x !== v);
    preview.set({ omitted: on ? omit : [...omit, v], added: on ? [...added, v] : added });
  };

  async function save(change: MemoryEdit) {
    setBusy(true);
    fail("");
    try {
      await client.request("memory.edit", change);
      if (change.kind === "add" || change.kind === "edit") edit(null);
      if (change.kind === "propose") { compose(undefined); search(""); }
    } catch (err) { fail(errorMessage(err)); }
    finally { setBusy(false); }
  }

  const mode = target?.projectId ? "project" : null;
  return <div className="emp-memory">
    {preview ? <>
      <div className="emp-memory__headline">
        <strong>{preview.selected.length ? `Sending ${preview.selected.length} to ${preview.recipient}` : "No preferences will be sent"}</strong>
        <button className="emp-link" onClick={() => { preview.close(); store.getState().openSettings("memory"); }}>Manage all</button>
      </div>
      <p>{mode ? `Clear standing instructions can be saved in this ${mode}.` : "Choose a project to learn automatically. You can still add a preference by hand."} Your current request takes priority.</p>
      <label className="emp-memory__switch">Use memory for this message
        <Switch label="Use memory for this message" checked={policy.recall && !preview.choice.skipRecall}
          disabled={!policy.recall} onChange={(v) => preview.set({ skipRecall: !v })} />
      </label>
      {mode && <label className="emp-memory__switch">
        {preview.choice.external ? "Learning off for pasted or generated text" : "Learn from this message"}
        <Switch label="Learn from this message" checked={policy.learning && !preview.choice.external && !preview.choice.skipLearning}
          disabled={!policy.learning || preview.choice.external} onChange={(v) => preview.set({ skipLearning: !v })} />
      </label>}
      {(!policy.learning || !policy.recall) && <p>Some memory settings are paused in Settings.</p>}
    </> : <>
      <h3>Shared memory</h3>
      <p>Teach one agent a preference and carry it to another. EMP keeps these notes on this Mac. Only the preferences and approved skills shown in a composer go to its selected agent.</p>
      <label className="emp-memory__switch"><span>Learn standing preferences<small>From your own words in a project. Pasted text, old chats and agent replies are excluded.</small></span>
        <Switch label="Learn standing preferences" checked={policy.learning} disabled={busy}
          onChange={(learning) => void save({ kind: "policy", policy: { ...policy, learning } })} />
      </label>
      <label className="emp-memory__switch"><span>Recall preferences and skills<small>Pause sharing without deleting anything. Previously sent messages stay in their original sessions.</small></span>
        <Switch label="Recall relevant preferences" checked={policy.recall} disabled={busy}
          onChange={(recall) => void save({ kind: "policy", policy: { ...policy, recall } })} />
      </label>
    </>}
    <div className="emp-memory__headline">
      <strong>{preview ? "Available here" : "Saved items"} · {library.entries.length}</strong>
      {!draft && !writing && <div className="emp-memory__actions">
        {places.length > 0 && <button type="button" className="emp-link" onClick={() => {
          fail("");
          compose({ key: preview ? places[0]!.key : "" });
        }}>Teach a skill</button>}
        <button type="button" className="emp-link" onClick={() => {
        fail("");
        const currentScope = preview && scopes.find((item) => item.scope.kind === mode);
        edit({ key: currentScope ? id(currentScope.scope) : "", text: "" });
      }}>Add preference</button></div>}
    </div>
    {writing && <SkillEditor key={(writing.previous ?? "") + (writing.skill?.steps ?? "")} draft={writing} scopes={places}
      thread={target?.threadId ?? null} busy={busy} save={(change) => void save(change)}
      cancel={() => { compose(undefined); fail(""); }} />}
    {draft && <form className="emp-memory__form" onSubmit={(event) => {
      event.preventDefault();
      const scope = scopes.find((s) => id(s.scope) === draft.key)?.scope;
      if (!scope || !draft.text.trim()) return;
      void save(draft.version ? { kind: "edit", version: draft.version, scope, text: draft.text } : { kind: "add", scope, text: draft.text });
    }}>
      <input autoFocus className="emp-input" aria-label="Preference" placeholder="Always use the workspace highlight for glass." maxLength={320}
        value={draft.text} onChange={(e) => edit({ ...draft, text: e.target.value })} />
      <select aria-label="Remember for" className="emp-select" value={draft.key} onChange={(e) => edit({ ...draft, key: e.target.value })}>
        <option value="" disabled>Choose where this applies</option>
        {scopes.map((item) => <option key={id(item.scope)} value={id(item.scope)}>{item.name}</option>)}
      </select>
      {draft.version && <small>EMP keeps ten edits. Moving this preference to another scope or forgetting it clears that history.</small>}
      <div className="emp-memory__actions">
        <button type="submit" className="emp-button emp-button--primary" disabled={busy || !draft.text.trim() || !draft.key}>Save preference</button>
        <button type="button" className="emp-button" disabled={busy} onClick={() => { edit(null); fail(""); }}>Cancel</button>
      </div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {library.entries.length > 5 && <input className="emp-input" type="search" placeholder="Search preferences" aria-label="Search preferences" value={query} onChange={(e) => search(e.target.value)} />}
    {!rows.length && !draft && !writing && <p>{query ? "No matching preferences." : mode ? "Try typing “Always use the chosen highlight for glass.”" : "Your saved preferences will appear here."}</p>}
    {rows.map((entry) => {
      const previous = entry.conflictsWith ? library.entries.find((p) => p.version === entry.conflictsWith) : undefined;
      const sent = delivered.includes(entry.version);
      const checked = preview?.selected.includes(entry.version);
      return <div key={entry.id} className="emp-memory__row">
        <label>
          {preview && !entry.conflictsWith && !entry.skill?.pending && !sent && <input type="checkbox" disabled={!policy.recall || preview.choice.skipRecall || (!checked && preview.selected.length >= 5)}
            checked={!!checked} onChange={(e) => toggle(entry, e.target.checked)} />}
          <span>{entry.skill ? entry.skill.name : entry.text}</span>
        </label>
        <small>{scopeName(entry.scope)} · {entry.skill ? (entry.skill.pending ? "Skill draft · excluded from recall" : "Approved skill") : entry.manual ? "Manual" : "Learned"}{sent ? " · Already in this chat" : ""}</small>
        {entry.skill?.pending ? <div className="emp-memory__review">
          <SkillText skill={entry.skill} />
          {previous?.skill && <details className="emp-memory__history"><summary>Compare current version</summary>
            <SkillText skill={previous.skill} /></details>}
          {entry.conflictsWith && !previous ? <p>The original skill changed. Discard this draft and revise the current version.</p>
            : <button type="button" className="emp-button emp-button--primary" disabled={busy}
              onClick={() => void save({ kind: "accept", version: entry.version })}>Approve skill</button>}
        </div> : entry.skill && <details className="emp-memory__history">
          <summary>Instructions</summary>
          <SkillText skill={entry.skill} />
          <ExportSkill skill={entry.skill} />
        </details>}
        {!entry.skill && entry.conflictsWith && <div className="emp-memory__review">
          <strong>Needs review · excluded from recall</strong>
          <p>{previous ? "Your current preference is “" + previous.text + "”" : "The original preference changed. Edit or discard this suggestion."}</p>
          {previous && <button type="button" className="emp-link" disabled={busy}
            onClick={() => void save({ kind: "accept", version: entry.version })}>Use suggested preference</button>}
        </div>}
        <div className="emp-memory__actions">
          {entry.sourceThread && <button type="button" className="emp-link" onClick={() => {
            preview?.close();
            const state = store.getState();
            state.closeSettings();
            void state.openThread(entry.sourceThread!, entry.skill || entry.manual ? undefined : { text: entry.text, at: entry.createdAt });
          }}>Source · {entry.sourceHarness} · {new Date(entry.createdAt).toLocaleDateString()}</button>}
          <button type="button" className="emp-link" disabled={busy} onClick={(event) => {
            if (entry.skill) {
              fail("");
              edit(null);
              compose({ previous: entry.version, key: id(entry.scope), skill: entry.skill });
            } else editEntry(entry, entry.text);
            event.currentTarget.closest(".emp-memory")?.scrollIntoView({ block: "start" });
          }}>{entry.skill ? "Revise" : "Edit"}</button>
          <ConfirmButton label={entry.conflictsWith || entry.skill?.pending ? "Discard" : "Forget"} confirm={entry.conflictsWith || entry.skill?.pending ? "Discard suggestion?" : "Forget and clear history?"} className="emp-link" disabled={busy}
            onConfirm={() => void save({ kind: "forget", version: entry.version })} />
        </div>
        {entry.manual && !entry.conflictsWith && !entry.skill?.pending && entry.updatedAt > entry.createdAt &&
          <PastVersions key={entry.version} entry={entry} restore={({ text, skill }) => {
            if (skill) { edit(null); compose({ key: id(entry.scope), previous: entry.version, skill }); }
            else editEntry(entry, text);
          }} />}
      </div>;
    })}
    {preview && <div className="emp-memory__actions"><button className="emp-button" onClick={preview.close}>Done</button></div>}
  </div>;
}

export function MemoryPage() {
  const state = useLibrary(null);
  if (!state) return <p>Loading preferences…</p>;
  if (!state.library) return <p role="alert">Memory is unavailable. Check that the EMP app and background service are up to date. {state.error}</p>;
  return <MemoryPanel library={state.library} />;
}

export function useTurnMemory(draft: string, target: MemoryTarget, recipient: string, enabled = true) {
  const library = useLibrary(target, enabled)?.library;
  const text = useWorkspace((s) => s.draftTexts[draft] ?? "");
  const store = useWorkspaceStore();
  const choice = useWorkspace((s) => s.memoryChoices[draft]) ?? {};
  const set = (patch: MemoryChoice) => store.getState().chooseMemory(draft, patch);
  const [open, show] = useState(false);
  const [tab, switchTab] = useState<"memory" | "notes" | "code" | "checks" | "compare">("memory");
  const scope = library?.target ?? null;
  const references = useProjectReferences(scope, text, choice);
  const code = !!scope?.projectId;
  const items = library ? recall(library, text, choice) : [];
  const selected = items.map((entry) => entry.version);
  const countLabel = (items.every((e) => e.skill) ? "skill" : items.some((e) => e.skill) ? "item" : "preference") + (items.length > 1 ? "s" : "");
  const notes = choice.notes ?? [];
  const label = notes.length ? `Shared context · ${notes.length} note${notes.length === 1 ? "" : "s"}` : references.length ? `Shared context · ${references.length} code excerpt${references.length === 1 ? "" : "s"}` : selected.length ? `${selected.length} ${countLabel} for ${recipient}` : "Shared memory";
  const turn = (body: string) => {
    if (!library) return undefined;
    const options = store.getState().memoryChoices[draft] ?? {};
    const current = memoryTurn(library, body, { ...options, notes: options.notes?.filter((n) => notes.includes(n)) });
    // If a late composer change occurred, never send a preference the owner hasn't seen.
    if (current) {
      current.include = current.include.filter((version) => selected.includes(version));
      if (references.length) current.references = references.map((piece) => piece.source);
    }
    return current;
  };
  const button = library && <>
    <button type="button" className="emp-memory-button" title="Shared context · Notes, preferences and project tools" aria-label={label} data-used={!!(selected.length + references.length + notes.length) || undefined}
      onClick={() => { switchTab(notes.length ? "notes" : references.length ? "code" : "memory"); show(true); }}>
      <IconMemory />{references.length > 0 && <span>{references.length} code</span>}{selected.length > 0 && <span>{selected.length}<span className="emp-memory-button__word"> {countLabel}</span></span>}
    </button>
    {open && <ThreadDialog title="Shared context" close={() => show(false)}>
      <div className="emp-thread-editor">
        <div className="emp-tools-tabs">
          <button className="emp-button" aria-pressed={tab === "memory"} onClick={() => switchTab("memory")}>Preferences</button>
          <button className="emp-button" aria-pressed={tab === "notes"} onClick={() => switchTab("notes")}>Notes</button>
          {code && <button className="emp-button" aria-pressed={tab === "code"} onClick={() => switchTab("code")}>Project code</button>}
          {scope?.threadId && <button className="emp-button" aria-pressed={tab === "checks"} onClick={() => switchTab("checks")}>Checks</button>}
          {code && <button className="emp-button" aria-pressed={tab === "compare"} onClick={() => switchTab("compare")}>Compare</button>}
        </div>
        {tab === "notes" ? <NotePicker choice={choice} set={set} />
          : tab === "compare" && code && scope?.projectId ? <ProjectComparisons key={scope.projectId} project={scope.projectId} preferred={scope.agentId} initial={text} close={() => show(false)} />
          : tab === "code" && code && scope ? <ProjectTools target={scope} references={references} set={set} />
          : tab === "checks" && scope?.threadId ? <Reports key={scope.threadId} threadId={scope.threadId} close={() => show(false)} />
          : <MemoryPanel library={library} preview={{ choice, set, recipient, selected, close: () => show(false) }} />}
      </div>
    </ThreadDialog>}
  </>;
  const attachedNotes = notes.map((n) => <div key={n.id} className="emp-attached-note">
    <IconNotes />
    <span className="emp-truncate">{noteTitle(n)}</span>
    <button type="button" className="emp-icon-button" aria-label={`Remove note ${noteTitle(n)}`}
      onClick={() => set({ notes: notes.filter((item) => item.id !== n.id) })}><IconClose /></button>
  </div>);
  const noteBlock = (msg: string) => {
    if (!notes.length) return;
    if (!library?.target) return "Shared context is unavailable. Wait for it to reconnect or remove the attached notes.";
    if (msg.trimStart().startsWith("/")) return "Send a regular message with these notes or remove them to run a command.";
  };
  return { button, turn, attachedNotes, noteBlock, markExternal: () => set({ external: true }) };
}

/** Kept above the changing thread view so a fast first-turn transition cannot lose Undo. */
export function MemoryNotice() {
  const client = useClient();
  const store = useWorkspaceStore();
  const [queue, set] = useState<MemoryEntry[]>([]);
  const [error, fail] = useState("");
  const item = queue[0];
  const dismiss = () => { set((q) => q.slice(1)); fail(""); };
  useEffect(() => client.on("memory.changed", ({ learned }) => {
    if (learned) set((items) => [...items, learned]);
  }), [client]);
  useEffect(() => {
    if (!item || error) return;
    const handle = setTimeout(dismiss, 16000);
    return () => clearTimeout(handle);
  }, [item, error]);
  if (!item) return null;
  return <aside className="emp-memory-notice" role="status">
    <IconMemory />
    <div><strong>{item.conflictsWith ? "Review a conflicting preference" : "Remembered for this " + item.scope.kind}</strong><p>{error || item.text}</p></div>
    {item.conflictsWith && <button type="button" className="emp-link"
      onClick={() => { dismiss(); store.getState().openSettings("memory"); }}>Review</button>}
    {!error && <button className="emp-link" type="button"
      onClick={() => void client.request("memory.edit", { kind: "forget", version: item.version }).then(dismiss, (e: unknown) => fail(errorMessage(e)))}>Undo</button>}
    <button type="button" className="emp-icon-button" aria-label="Dismiss memory notice" onClick={dismiss}><IconClose /></button>
  </aside>;
}
