import type { MemoryEdit, MemoryEntry, MemoryLibrary, MemoryRevision, MemorySkill, MemoryScope, MemoryTarget, MemoryTurn, Thread } from "@emp/protocol";

/** Session-only fixtures for the offline demo and client tests. */
export class DemoMemory {
  entries: MemoryEntry[] = [];
  policy = { learning: true, recall: true };
  delivered = new Map<string, Set<string>>();
  seq = 0;
  history = new Map<string, MemoryRevision[]>();
  versions(version: string) {
    const row = this.entries.find((r) => r.version === version);
    return row && this.history.get(row.id) || [];
  }
  list(target: MemoryTarget | null): MemoryLibrary {
    const entries = this.entries.filter(({ scope }) => scope.kind !== "design" &&
      (!target || scope.kind === "personal" || scope.id === (scope.kind === "project" ? target.projectId : target.agentId)));
    return { policy: this.policy, entries, target, delivered: [...(this.delivered.get(target?.threadId ?? "") ?? [])] };
  }
  edit(change: MemoryEdit) {
    if (change.kind === "policy") { this.policy = change.policy; return; }
    if (change.kind === "add") { this.add(change.scope, change.text); return; }
    if (change.kind === "propose") {
      const { skill, previous, source, scope } = change;
      const text = [skill.name, skill.trigger, skill.steps, skill.verify].join("\n");
      const older = this.entries.find((r) => r.version === previous);
      const row = older?.skill?.pending ? older : this.add(scope, text);
      if (!row) throw new Error("This skill is unchanged.");
      if (previous && row !== older) row.conflictsWith = previous;
      row.text = text;
      row.skill = { ...skill, pending: true };
      row.sourceThread = source ?? older?.sourceThread ?? null;
      row.sourceHarness = older?.sourceHarness ?? null;
      row.version = String(++this.seq);
      return;
    }
    const row = this.entries.find((r) => r.version === change.version);
    if (!row) throw new Error("That preference has changed.");
    if (change.kind === "forget") {
      this.entries = this.entries.filter((r) => r !== row);
      this.history.delete(row.id);
    } else if (change.kind === "accept") {
      if (row.skill?.pending && !row.conflictsWith) {
        row.skill = { ...row.skill, pending: false };
        row.version = String(++this.seq);
        return;
      }
      if (!row.conflictsWith) throw new Error("That preference has changed.");
      const original = this.entries.find((r) => r.version === row.conflictsWith);
      this.edit({ kind: "edit", version: row.conflictsWith, scope: row.scope, text: row.text });
      if (original && row.skill) original.skill = { ...row.skill, pending: false } satisfies MemorySkill;
      this.edit({ kind: "forget", version: change.version });
    } else {
      if (JSON.stringify(row.scope) !== JSON.stringify(change.scope)) {
        this.history.delete(row.id);
        row.sourceThread = null;
        row.sourceHarness = null;
      } else if (row.text !== change.text) {
        this.history.set(row.id, [{ text: row.text, at: row.updatedAt, ...(row.skill ? { skill: row.skill } : {}) }, ...this.versions(row.version)].slice(0, 10));
      }
      Object.assign(row, { text: change.text, scope: change.scope, version: String(++this.seq), updatedAt: Date.now(), manual: true });
      delete row.conflictsWith;
    }
  }
  add(scope: MemoryScope, text: string, source?: Thread) {
    if (!text.trim() || this.entries.some((r) => r.text === text && JSON.stringify(r.scope) === JSON.stringify(scope))) return null;
    const row: MemoryEntry = {
      id: String(++this.seq), version: String(this.seq), scope, text, manual: !source, createdAt: Date.now(), updatedAt: Date.now(),
      sourceThread: source?.id ?? null, sourceHarness: source?.harness ?? null,
    };
    const normalize = (s: string) => s.toLowerCase().replace(/^(?:always|never) /, "").replace(/[.!]$/, "");
    const conflict = this.entries.find((r) => !r.conflictsWith && JSON.stringify(scope) === JSON.stringify(r.scope)
      && normalize(text) === normalize(r.text) && /^never /i.test(text) !== /^never /i.test(r.text));
    if (source && conflict) row.conflictsWith = conflict.version;
    this.entries.unshift(row);
    return row;
  }
  send(t: Thread, intent: MemoryTurn, body: string) {
    const seen = this.delivered.get(t.id) ?? new Set<string>();
    const { projectId } = intent.target;
    const scope: MemoryScope | null = projectId ? { kind: "project", id: projectId } : null;
    const learned = scope && this.policy.learning && intent.learn && /^(?:(?:for|in) [^,]+, )?(?:always|never|remember that|from now on|i prefer) /i.test(body)
      && !/password|secret|api key|this time|token|[?<>\n]/i.test(body) && body.length <= 320 ? this.add(scope, body, t) : null;
    if (this.policy.recall) for (const version of intent.include) seen.add(version);
    if (learned) seen.add(learned.version);
    this.delivered.set(t.id, seen);
    return learned;
  }
}
