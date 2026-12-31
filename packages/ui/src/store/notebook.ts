import { createStore } from "zustand/vanilla";
import { EmpRpcError, errorMessage } from "@emp/client";
import { RPC_ERROR_CODES, type Note, type NoteSummary, type NoteText } from "@emp/protocol";
import type { KeyValueStore } from "../host";
import { createNoteWriter, type NoteWriter } from "./noteWriter";
import type { WorkspaceClient } from "./workspace";

const RECOVERY = "notes.unsaved.v1";

export function noteError(e: unknown) {
  return e instanceof EmpRpcError && e.code === RPC_ERROR_CODES.METHOD_NOT_FOUND
    ? "Notes needs the updated EMP background service. Finish active work, then sign out of your Mac and back in."
    : errorMessage(e);
}

/** One lookup table per list response, shared by cards, breadcrumbs and move options. */
export function indexNotes(all: NoteSummary[]) {
  const byId = new Map(all.map((n) => [n.id, n]));
  const children = new Map<string | null, NoteSummary[]>();
  for (const note of all) {
    const group = children.get(note.parentId) ?? [];
    group.push(note);
    children.set(note.parentId, group);
  }
  function path(id: string | null) {
    const result: NoteSummary[] = [];
    const seen = new Set<string>();
    let item = id && byId.get(id);
    while (item && !seen.has(item.id)) {
      seen.add(item.id);
      result.push(item);
      item = item.parentId && byId.get(item.parentId);
    }
    return result.reverse();
  }
  return { all, byId, children, path };
}

export type NoteIndex = ReturnType<typeof indexNotes>;

export function noteTitle(n: { title: string }) {
  return n.title.trim() || "Untitled";
}

function isDraft(value: unknown): value is Note {
  const n = value as Partial<Note> | null;
  return !!n && typeof n.id === "string" && typeof n.version === "string" &&
    (n.parentId === null || typeof n.parentId === "string") && typeof n.suki === "boolean" &&
    typeof n.title === "string" && typeof n.body === "string";
}

interface Editor {
  note: Note | null;
  dirty: boolean;
  saving: boolean;
  busy: boolean;
  error: string;
  saveError: string;
  query: string;
}

/** One editor per workspace, kept alive while the owner looks at a chat. Only the
 * unacknowledged draft lives in host preferences. The daemon owns all saved notes. */
export function createNotebook(client: Pick<WorkspaceClient, "request">, prefs?: KeyValueStore) {
  const state = createStore<Editor>(() => ({
    note: null, dirty: false, saving: false, busy: false, error: "", saveError: "", query: "",
  }));
  const { getState: get, setState: set } = state;
  const writers = new Map<string, NoteWriter>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<boolean> | undefined;
  let recovery: Promise<void> | undefined;
  let restoring: Promise<void> | undefined;
  let backedUp: Note | undefined;

  function remember(value: Note | null) {
    if (!prefs) return;
    // Serialize async hosts too, so an old clear never overtakes a new keystroke.
    const save = async () => {
      if (value) {
        await prefs.set(RECOVERY, value);
        backedUp = value;
      } else if (backedUp) {
        // Another window may have started writing since this save went out.
        const held = await prefs.get(RECOVERY);
        if (isDraft(held) && held.id === backedUp.id && held.version === backedUp.version &&
            held.title === backedUp.title && held.body === backedUp.body &&
            held.suki === backedUp.suki && held.parentId === backedUp.parentId) {
          await prefs.set(RECOVERY, null);
        }
        backedUp = undefined;
      }
    };
    const next = (recovery ? recovery.then(save) : save()).catch(() => {
      if (value && get().dirty) set({ error: "Draft backup unavailable. Keep this window open until saved." });
    });
    recovery = next;
    void next.then(() => { if (recovery === next) recovery = undefined; });
  }

  function restore() {
    return restoring ??= (async () => {
      if (!prefs) return;
      set({ busy: true });
      try {
        const n = await prefs.get(RECOVERY);
        if (isDraft(n) && !get().note) {
          backedUp = n;
          set({ note: n, dirty: true, saveError: "Recovered an unsaved draft. Review it before saving." });
        }
      } catch { set({ error: "Could not check for an unsaved draft." }); }
      finally { set({ busy: false }); }
    })();
  }

  async function write(): Promise<boolean> {
    set({ saving: true, saveError: "" });
    try {
      while (get().dirty) {
        const sent = get().note!;
        const saved = await client.request("notes.save", sent);
        const latest = get().note!;
        // Text entered during this request belongs to the next revision.
        if (latest !== sent) {
          const note = { ...latest, version: saved.version };
          set({ note });
          remember(note);
        } else {
          set({ note: saved, dirty: false, error: "" });
          remember(null);
        }
      }
      return true;
    } catch (e) {
      set({ saveError: noteError(e) });
      remember(get().note);
      return false;
    } finally {
      set({ saving: false });
    }
  }

  function flush() {
    clearTimeout(timer);
    if (writing) return writing;
    if (!get().dirty) return Promise.resolve(true);
    writing = write().finally(() => { writing = undefined; });
    return writing;
  }

  function edit(patch: Partial<Pick<Note, "title" | "body" | "parentId" | "suki">>) {
    const s = get();
    if (!s.note || s.busy) return;
    const note = { ...s.note, ...patch };
    set({ note, dirty: true });
    remember(note);
    clearTimeout(timer);
    if (!s.saveError && !s.saving) timer = setTimeout(() => void flush(), 350);
  }

  // Keep each transcript with its own note even across tab switches. No drafts
  // are shared with a second workspace, the prompt coach or the chat composer.
  function writer(id: string) {
    let session = writers.get(id);
    if (!session) {
      session = createNoteWriter(() => {
        const s = get();
        return !s.busy && !s.saveError && s.note?.id === id ? s.note : null;
      }, flush, edit);
      writers.set(id, session);
    }
    return session;
  }

  // Listing notes should neither allocate empty writers nor show private
  // transcript snippets in the note list or search results.
  function hasDraft(id: string) {
    const s = writers.get(id)?.state.getState();
    return !!s && !!(s.pending || s.review || s.thoughts.trim());
  }

  // Transitions lock the editor, then drain writes before changing the current ID.
  async function transition(load: () => Promise<Note | null>, replaceDraft = false) {
    if (get().busy || (replaceDraft && get().saving)) return;
    set({ busy: true, error: "" });
    try {
      if (!replaceDraft && (get().saveError || !await flush())) return;
      const note = await load();
      if (replaceDraft) remember(null);
      set({ note, dirty: false, saveError: "" });
    } catch (e) { set({ error: noteError(e) }); }
    finally { set({ busy: false }); }
  }

  const open = (id: string | null) => transition(async () => id ? client.request("notes.get", { id }) : null);
  const create = (parentId: string | null, text?: NoteText) => transition(() => client.request("notes.save", {
    id: null, version: null, parentId, title: text?.title ?? "", body: text?.body ?? "", suki: false,
  }));
  const remove = () => transition(async () => {
    const n = get().note!;
    await client.request("notes.delete", { id: n.id, version: n.version });
    writers.get(n.id)?.stop();
    writers.delete(n.id);
    return null;
  });
  const saveCopy = () => transition(() => {
    const { title, body } = get().note!;
    return client.request("notes.save", { id: null, version: null, parentId: null, title, body, suki: false });
  }, true);
  const discard = () => transition(async () => null, true);

  async function refresh(index?: NoteIndex) {
    const { note, busy, dirty } = get();
    if (!note || busy || dirty || index?.byId.get(note.id)?.version === note.version) return;
    const stillOpen = () => get().note === note && !get().busy && !get().dirty;
    try {
      const current = await client.request("notes.get", { id: note.id });
      if (stillOpen() && current.version !== note.version) set({ note: current, error: "" });
    } catch (e) {
      if (!stillOpen()) return;
      if (e instanceof EmpRpcError && e.code === RPC_ERROR_CODES.NOT_FOUND) {
        writers.get(note.id)?.stop();
        writers.delete(note.id);
        set({ note: null, error: "This note was deleted elsewhere." });
      } else set({ error: noteError(e) });
    }
  }

  function leave() {
    clearTimeout(timer);
    if (!get().saveError) void flush();
  }

  return { state, restore, open, create, edit, writer, hasDraft, flush, leave, remove, saveCopy, discard, refresh };
}
