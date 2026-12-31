import { EmpClient } from "@emp/client";
import { MockServer } from "@emp/client/mock";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNotebook } from "./notebook";

const clients: EmpClient[] = [];
afterEach(() => { for (const c of clients.splice(0)) c.dispose(); });

async function setup() {
  const server = new MockServer();
  const client = new EmpClient(server.factory, { token: "t", client: { kind: "browser", version: "test" } });
  clients.push(client);
  await client.connect();
  let draft: unknown;
  const prefs = {
    get: async () => draft,
    set: async (_: string, value: unknown) => { draft = value; },
  };
  const book = createNotebook(client, prefs);
  await book.restore();
  await book.create(null);
  return { client, server, book, prefs, get: book.state.getState };
}

describe("notebook", () => {
  it("marks pending words by note without autosaving them, then adds the exact text on request", async () => {
    const { book, get, client, prefs } = await setup();
    const { id } = get().note!;
    const words = "    keep this indentation\n\nAnother line\n";
    expect(book.hasDraft(id)).toBe(false);
    book.writer(id).setThoughts(words);
    await book.create(id);
    expect(book.hasDraft(id)).toBe(true);
    expect(book.hasDraft(get().note!.id)).toBe(false);
    expect(book.writer(id).insert()).toBe(false);
    expect((await client.request("notes.get", { id })).body).toBe("");
    expect(await prefs.get()).toBeUndefined();
    await book.open(id);
    expect(book.writer(id).insert()).toBe(true);
    expect(book.hasDraft(id)).toBe(false);
    await book.flush();
    expect((await client.request("notes.get", { id })).body).toBe(words);
    book.writer(id).undo();
    expect(book.hasDraft(id)).toBe(true);
    await book.remove();
    expect(book.hasDraft(id)).toBe(false);
  });

  it("serializes edits through the latest server version before switching notes", async () => {
    const { book, get, client, server } = await setup();
    const id = get().note!.id;
    book.edit({ title: "Idea", body: "one" });
    const pending = book.flush();
    book.edit({ body: "one two" });
    await book.create(id);
    expect(await pending).toBe(true);
    expect(get().note).toMatchObject({ parentId: id, title: "", body: "", suki: false });
    expect(await client.request("notes.get", { id })).toMatchObject({ title: "Idea", body: "one two" });
    expect(server.received.filter((r) => r.method === "notes.save")).toHaveLength(4);
  });

  it("saves immediately when leaving before the debounce", async () => {
    const { book, get, client, prefs } = await setup();
    const id = get().note!.id;
    book.edit({ body: "Last keystroke" });
    expect(await prefs.get()).toMatchObject({ body: "Last keystroke" });
    book.leave();
    expect(get().saving).toBe(true);
    await vi.waitFor(() => expect(get().dirty).toBe(false));
    expect(await prefs.get()).toBeNull();
    expect((await client.request("notes.get", { id })).body).toBe("Last keystroke");
  });

  it("does not clear a second window's pending draft when the first save finishes", async () => {
    const { book, client, prefs } = await setup();
    const other = createNotebook(client, prefs);
    await other.restore();
    await other.create(null);
    book.edit({ body: "First" });
    const pending = book.flush();
    other.edit({ body: "Second" });
    await pending;
    expect(await prefs.get()).toMatchObject({ body: "Second" });
    await other.flush();
    await vi.waitFor(async () => expect(await prefs.get()).toBeNull());
  });

  it("keeps both edits on a conflict and recovers the unsaved draft as a private copy", async () => {
    const { book, get, client, prefs } = await setup();
    const original = get().note!;
    book.edit({ body: "local edit", suki: true });
    await client.request("notes.save", { ...original, body: "other window" });
    await book.refresh();
    await book.open(null);
    expect(get().saveError).toMatch(/changed/);
    expect(get().note!.body).toBe("local edit");
    const reopened = createNotebook(client, prefs);
    await reopened.restore();
    expect(reopened.state.getState().saveError).toMatch(/Recovered/);
    await reopened.saveCopy();
    expect(reopened.state.getState().note).toMatchObject({ body: "local edit", suki: false, parentId: null });
    expect(reopened.state.getState().note!.id).not.toBe(original.id);
    expect((await client.request("notes.get", { id: original.id })).body).toBe("other window");
    await vi.waitFor(async () => expect(await prefs.get()).toBeNull());
  });

  it("rejects a cyclic move without losing the open note, then allows discard", async () => {
    const { book, get } = await setup();
    const parent = get().note!.id;
    await book.create(parent);
    const child = get().note!.id;
    await book.open(parent);
    book.edit({ parentId: child });
    expect(await book.flush()).toBe(false);
    expect(get().saveError).toMatch(/subnotes/);
    await book.discard();
    await book.open(parent);
    expect(get().note!.parentId).toBeNull();
    await book.remove();
    await book.open(child);
    expect(get().note!.parentId).toBeNull();
  });
});
