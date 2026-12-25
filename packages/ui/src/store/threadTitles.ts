import { EmpRpcError } from "@emp/client";
import { RPC_ERROR_CODES, type Page, type Thread, type ThreadsListParams } from "@emp/protocol";
import type { KeyValueStore } from "../host";
import { cleanTitle } from "../lib/format";
import type { WorkspaceClient, WorkspaceState } from "./workspace";

/** Only changes made since connecting. A reset also overrides older, cached pages. */
export type TitleEdits = ReadonlyMap<string, string | null>;

export function customTitle(t: Thread, edits: TitleEdits) {
  return edits.has(t.id) ? edits.get(t.id) : t.automaticTitle === undefined ? null : t.title;
}

/** Markdown cleanup is for generated titles. A name like "build_v2_final" is literal. */
export function threadTitle(t: Thread, edits: TitleEdits) {
  return customTitle(t, edits) ?? cleanTitle(t.automaticTitle ?? t.title);
}

// The Mac login item can outlive the app bundle. Keep renames on this device
// while an older daemon finishes its work, then hand them over on reconnect.
const PENDING = "threads.pendingTitles";

export function createThreadTitles(client: WorkspaceClient, state: () => WorkspaceState, prefs?: KeyValueStore) {
  const pending = new Map<string, string>();
  const ready = prefs?.get(PENDING).then((value) => {
    if (!Array.isArray(value)) return;
    for (const entry of value) {
      if (typeof entry?.threadId === "string" && typeof entry.title === "string" && entry.title.trim()) {
        pending.set(entry.threadId, entry.title);
      }
    }
  }, () => {});
  const persist = (names: Map<string, string>) =>
    prefs?.set(PENDING, Array.from(names, ([threadId, title]) => ({ threadId, title })));

  async function save(thread: Thread, title: string | null): Promise<Thread> {
    await ready;
    try {
      const saved = await client.request("threads.rename", { threadId: thread.id, title });
      if (pending.delete(thread.id)) await persist(pending);
      return saved;
    } catch (err) {
      if (!prefs || !(err instanceof EmpRpcError) || err.code !== RPC_ERROR_CODES.METHOD_NOT_FOUND) throw err;
      const next = new Map(pending);
      if (title === null) next.delete(thread.id);
      else next.set(thread.id, title);
      await persist(next);
      if (title === null) pending.delete(thread.id);
      else pending.set(thread.id, title);
      const { automaticTitle = thread.title, ...rest } = thread;
      return title === null ? { ...rest, title: automaticTitle } : { ...thread, automaticTitle, title };
    }
  }

  async function sync(active: () => boolean, show: (names: ReadonlyMap<string, string>) => void) {
    await ready;
    if (!active() || !pending.size) return;
    show(new Map(pending));
    for (const [threadId, title] of pending) {
      if (!active()) return;
      try {
        const thread = await client.request("threads.get", { threadId });
        if (!active() || pending.get(threadId) !== title) continue;
        // A newer name on another device wins over an old pending change.
        if (thread.automaticTitle === undefined) await client.request("threads.rename", { threadId, title });
        else show(new Map([[threadId, thread.title]]));
      } catch (err) {
        if (!(err instanceof EmpRpcError) || err.code !== RPC_ERROR_CODES.NOT_FOUND) return;
      }
      if (pending.get(threadId) === title) {
        pending.delete(threadId);
        await persist(pending);
      }
    }
  }

  /** Search normally runs in SQLite. On an older daemon, merge any local
   * matches before paging so a renamed, older thread is still discoverable. */
  async function list(params: ThreadsListParams): Promise<Page<Thread>> {
    const query = params.query?.trim().toLowerCase();
    if (!query || !pending.size) return client.request("threads.list", params);
    const offset = params.offset ?? 0;
    const limit = params.limit ?? 100;
    const names = new Map(pending);
    const local = await Promise.all([...names.keys()].map((threadId) =>
      client.request("threads.get", { threadId }).catch(() => null)));
    const items = new Map<string, Thread>();
    // A local edit can displace at most one search result. Avoid walking
    // the whole index for a common substring while an upgrade is pending.
    const needed = offset + limit + names.size;
    let total = 0;
    let seen = 0;
    while (seen < needed) {
      const page = await client.request("threads.list", { ...params, offset: seen, limit: Math.min(1000, needed - seen) });
      total = page.total;
      for (const t of page.items) items.set(t.id, t);
      seen += page.items.length;
      if (!page.items.length || seen >= total) break;
    }
    const { agents, groups } = state();
    for (const t of local) {
      if (!t || (params.parentId ? t.parentId !== params.parentId : !params.includeAutomated && t.automated)) continue;
      if (params.topLevel && t.parentId || params.harness && t.harness !== params.harness) continue;
      if (params.projectId && t.projectId !== params.projectId) continue;
      if (params.ungrouped && groups.data?.some((g) => g.threads.some((row) => row.id === t.id))) continue;
      const coordinator = !!agents.data?.some((agent) => agent.coordinator && agent.id === t.agentId);
      if (params.coordinator !== undefined && params.coordinator !== coordinator) continue;
      if (t.cwd?.toLowerCase().includes(query)) continue; // Still matches the folder either way.
      const before = t.title.toLowerCase().includes(query);
      const after = names.get(t.id)!.toLowerCase().includes(query);
      if (before === after) continue;
      if (after) items.set(t.id, t);
      else items.delete(t.id);
      total += after ? 1 : -1;
    }
    const sorted = [...items.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return { items: sorted.slice(offset, offset + limit), total: Math.max(0, total), offset };
  }

  return { save, sync, list };
}
