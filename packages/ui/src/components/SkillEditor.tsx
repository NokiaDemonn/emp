import { useRef, useState } from "react";
import { errorMessage } from "@emp/client";
import type { MemoryEdit, MemoryScope, MemorySkill } from "@emp/protocol";
import { skillMatches } from "../lib/memory";
import { passages } from "../lib/transfer";
import { useClient, useHost } from "../store/context";
import { exportSkill, importSkill, MAX_SKILL_BYTES } from "../lib/skillFile";

export type SkillDraft = { previous?: string; key: string; skill?: MemorySkill };
type Props = {
  draft: SkillDraft;
  scopes: { key: string; name: string; scope: MemoryScope }[];
  thread?: string | null;
  save(edit: MemoryEdit): void;
  cancel(): void;
  busy: boolean;
};
export function SkillEditor({ draft, scopes, thread, save, cancel, busy }: Props) {
  const client = useClient();
  const [key, choose] = useState(draft.key);
  const scope = scopes.find((item) => item.key === key)?.scope;
  const [skill, edit] = useState<MemorySkill>(draft.skill ?? { name: "", trigger: "", steps: "", verify: "", pending: true });
  const [source, setSource] = useState<string | null>(null);
  const [sample, test] = useState("");
  const [reading, wait] = useState(false);
  const [warning, warn] = useState("");
  const [original, preview] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const empty = !skill.name && !skill.trigger && !skill.steps && !skill.verify;
  async function fromFile(selected?: File) {
    if (!selected || !empty || reading || draft.previous) return;
    wait(true);
    warn("");
    preview("");
    try {
      if (!selected.name.toLowerCase().endsWith(".md") || selected.size > MAX_SKILL_BYTES) {
        throw new Error("Choose a Markdown file under 12 KiB.");
      }
      const text = await selected.text();
      const proposed = importSkill(text);
      edit(proposed);
      preview(text);
      setSource(null);
    } catch (err) { warn(errorMessage(err)); }
    finally { wait(false); }
  }
  const ready = scope && skill.name.trim() && skill.trigger.trim() && skill.steps.trim() && skill.verify.trim() && !busy && !reading;
  async function fromReply() {
    if (!thread || skill.steps || reading) return;
    wait(true);
    warn("");
    try {
      const first = await client.request("threads.transcript", { threadId: thread, limit: 40 });
      const last = first.total > 40
        ? await client.request("threads.transcript", { threadId: thread, limit: 40, offset: first.total - 40 })
        : first;
      const reply = passages(last.items, last.offset).reverse().find((item) => item.role === "assistant");
      if (!reply) throw new Error("No visible reply found. Write your own steps below.");
      if (reply.clipped || reply.text.length > 1600) warn("This is an excerpt. Check the steps for anything missing before you save.");
      const steps = reply.text.slice(0, 1600).replace(/[\uD800-\uDBFF]$/, "");
      edit((current) => current.steps ? current : { ...current, steps });
      setSource(thread);
    } catch (err) { warn(errorMessage(err)); }
    finally { wait(false); }
  }
  return <form className="emp-memory__form" onSubmit={(e) => {
    e.preventDefault();
    if (ready && scope) save({ kind: "propose", scope, source, skill, previous: draft.previous ?? null });
  }}>
    <strong>{draft.previous ? "Revise skill" : "Teach a skill"}</strong>
    <p>Keep a procedure for related requests. Review it before sharing. No tools or permissions are added.</p>
    {!draft.previous && empty && <>
      <input type="file" hidden accept=".md,text/markdown" aria-label="Choose skill file" ref={file}
        onChange={(ev) => { void fromFile(ev.currentTarget.files?.[0]); ev.currentTarget.value = ""; }} />
      <button type="button" className="emp-link" disabled={reading} onClick={() => file.current?.click()}>Import SKILL.md</button>
    </>}
    {original && <details className="emp-memory__history">
      <summary>Review original file</summary>
      <p>Only the text below is shown. Linked files stay closed. Check the steps and remove private information or unwanted actions before approval.</p>
      <div className="emp-memory__skill"><div>{original}</div></div>
    </details>}
    <label>Skill name
      <input className="emp-input" autoFocus disabled={reading} maxLength={72} placeholder="Check a glass finish" value={skill.name}
        onChange={(e) => edit({ ...skill, name: e.target.value })} />
    </label>
    <label>Remember for
      <select className="emp-select" value={key} disabled={!!draft.previous} onChange={(e) => choose(e.target.value)}>
        <option value="" disabled>Choose a project</option>
        {scopes.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
      </select>
    </label>
    <label>Trigger words or phrases
      <input className="emp-input" disabled={reading} maxLength={160} placeholder="frosted glass, pinned chats" value={skill.trigger}
        onChange={(e) => edit({ ...skill, trigger: e.target.value })} />
    </label>
    {thread && !skill.steps && <button type="button" className="emp-link" disabled={reading}
      onClick={() => void fromReply()}>{reading ? "Reading…" : "Start with the latest reply"}</button>}
    {warning && <p role="status">{warning}</p>}
    <label>Steps
      <textarea className="emp-input" rows={5} disabled={reading} maxLength={1600} value={skill.steps}
        placeholder="Try a light and a dark background. Keep corners square."
        onChange={(e) => edit({ ...skill, steps: e.target.value })} />
    </label>
    <label>How to check the result
      <input className="emp-input" disabled={reading} maxLength={320} value={skill.verify} placeholder="Confirm the highlight follows both themes."
        onChange={(e) => edit({ ...skill, verify: e.target.value })} />
    </label>
    <details className="emp-memory__history">
      <summary>Test a trigger</summary>
      <input className="emp-input" aria-label="Sample request" placeholder="Type a sample request" value={sample}
        onChange={(e) => test(e.target.value)} />
      {sample && <p role="status">{skillMatches(skill, sample) ? "This request matches." : "No matching phrase."} Tested locally.</p>}
    </details>
    <div className="emp-memory__actions">
      <button type="submit" className="emp-button emp-button--primary" disabled={!ready}>Save draft</button>
      <button className="emp-button" type="button" onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

export function ExportSkill({ skill }: { skill: MemorySkill }) {
  const host = useHost();
  const [busy, wait] = useState(false);
  const [message, say] = useState("");
  if (!host.download || skill.pending) return null;
  const save = async () => {
    if (busy) return;
    wait(true);
    say("");
    try {
      const file = new Blob([exportSkill(skill)], { type: "text/markdown" });
      if (await host.download?.("SKILL.md", file) !== false) say("Export requested.");
    } catch (err) { say(errorMessage(err)); }
    finally { wait(false); }
  };
  return <>
    <button type="button" className="emp-link" disabled={busy} onClick={() => void save()}>Export SKILL.md</button>
    {message && <small role="status">{message}</small>}
  </>;
}

export function SkillText({ skill }: { skill: MemorySkill }) {
  return <div className="emp-memory__skill">
    <small>For “{skill.trigger}”</small>
    <div>{skill.steps}</div>
    <small>Check</small>
    <div>{skill.verify}</div>
  </div>;
}
