import { EmpRpcError } from "@emp/client";
import { RPC_ERROR_CODES, type Thread } from "@emp/protocol";
import type { KeyValueStore } from "../host";
import type { WorkspaceClient } from "./workspace";

// The Mac login item can predate Saved. Keep only IDs on this device until
// the upgraded service takes over. Other failures must stay visible.
const PENDING = "threads.pendingSaves";

function rpcError(err: unknown, code: number) {
  return err instanceof EmpRpcError && err.code === code;
}

export function createSavedThreads(client: WorkspaceClient, prefs?: KeyValueStore) {
  async function pending(): Promise<string[]> {
    const raw = await prefs?.get(PENDING);
    return Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === "string" && !!id.trim()))] : [];
  }

  async function localThreads(ids: string[], known: Thread[] = []) {
    const byId = new Map(known.map((t) => [t.id, t]));
    const rows = await Promise.all(ids.map(async (threadId) => {
      try {
        return byId.get(threadId) ?? await client.request("threads.get", { threadId });
      } catch (err) {
        if (rpcError(err, RPC_ERROR_CODES.NOT_FOUND)) return null;
        throw err;
      }
    }));
    return rows.filter((t): t is Thread => !!t);
  }

  async function list() {
    const ids = await pending();
    let threads: Thread[];
    try {
      threads = await client.request("threads.saved");
    } catch (err) {
      if (!prefs || !rpcError(err, RPC_ERROR_CODES.METHOD_NOT_FOUND)) throw err;
      return localThreads(ids);
    }
    // Replaying oldest first preserves the order. A retry is idempotent.
    for (const threadId of ids.reverse()) {
      if (threads.some((t) => t.id === threadId)) continue;
      try {
        threads = await client.request("threads.setSaved", { threadId, saved: true });
      } catch (err) {
        if (!rpcError(err, RPC_ERROR_CODES.NOT_FOUND)) throw err;
      }
    }
    if (ids.length) await prefs?.set(PENDING, []);
    return threads;
  }

  async function change(thread: Thread, saved: boolean, current: Thread[]) {
    try {
      return await client.request("threads.setSaved", { threadId: thread.id, saved });
    } catch (err) {
      if (!prefs || !rpcError(err, RPC_ERROR_CODES.METHOD_NOT_FOUND)) throw err;
      const ids = await pending();
      if (saved && !ids.includes(thread.id)) ids.unshift(thread.id);
      const next = saved ? ids : ids.filter((id) => id !== thread.id);
      const threads = await localThreads(next, [...current, thread]);
      await prefs.set(PENDING, next);
      return threads;
    }
  }

  return { list, change };
}
