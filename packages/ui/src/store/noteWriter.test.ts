import { describe, expect, it, vi } from "vitest";
import type { Note, NoteText } from "@emp/protocol";
import { createNoteWriter, isCurrent, noteChatPrompt, noteFromReply, writingModel } from "./noteWriter";

const model = "openai/gpt-6.1-sol";

function setup() {
  let n: Note = { title: "Show", id: "abc", version: "1", body: "Draft", parentId: "personal", suki: false };
  const edit = vi.fn((patch: NoteText) => { n = { ...n, ...patch }; });
  const save = vi.fn(async () => true);
  const writer = createNoteWriter(() => n, save, edit);
  return { writer, save, edit, read: () => n, change: (p: Partial<Note>) => { n = { ...n, ...p }; }, get: writer.state.getState };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("Suki in Notes", () => {
  it("keeps one-time editing available for a non-Pi Suki without switching the profile", () => {
    const suki = { harness: "antigravity" as const, model: "gemini-4-carbon-low" };
    expect(writingModel(suki)).toBe(model);
    expect(suki.model).toBe("gemini-4-carbon-low");
    expect(writingModel({ harness: "pi", model: "test/model" })).toBe("test/model");
    expect(writingModel({ harness: "pi", model: "github-copilot/model" })).toBe(model);
  });

  it("can bring back a chat based on these words without absorbing a different take", async () => {
    const { writer, read, get } = setup();
    const reply = { title: "Show", body: "- [ ] Book the lighting" };
    writer.setThoughts("Book lighting");
    writer.state.setState({ style: "checklist" });
    await writer.suggest(model, async (params) => {
      const prompt = noteChatPrompt(params);
      expect(prompt).toContain("Make a task list");
      expect(prompt).toContain("Current note\n> Show\n> \n> Draft");
      expect(prompt).toContain("My words\n> Book lighting");
      expect(prompt).not.toContain("personal");
      expect(prompt).not.toContain("abc");
      return { threadId: "chat-2" };
    });
    expect(get().thoughts).toBe("Book lighting");
    expect(writer.reviewReply(read(), reply, "chat-1")).toBe(false);
    writer.setThoughts("New take");
    expect(writer.reviewReply(read(), reply, "chat-2")).toBe(false);
    writer.setThoughts("Book lighting");
    expect(writer.reviewReply(read(), reply, "chat-2")).toBe(true);
    expect(writer.apply()).toBe(true);
    expect(read().body).toBe(reply.body);
    writer.undo();
    expect(get().thoughts).toBe("Book lighting");
  });

  it("refuses to replace a revision changed while discussing a note in chat", async () => {
    const { writer, read, change } = setup();
    await writer.suggest(model, async () => ({ threadId: "chat-3" }));
    change({ body: "Revised after sending", version: "2" });
    expect(writer.reviewReply(read(), { title: "Show", body: "Drafted" }, "chat-3")).toBe(true);
    expect(writer.apply()).toBe(false);
    expect(writer.appendReply()).toBe(false);
    expect(read().body).toBe("Revised after sending");
  });

  it("offers chat replies for review without overwriting a transcript or editing immediately", () => {
    const { writer, read, get, edit } = setup();
    const reply = noteFromReply("# Lighting plan\n\nAsk Anna.\n- [ ] Test");
    expect(reply).toEqual({ title: "Lighting plan", body: "Ask Anna.\n- [ ] Test" });
    expect(noteFromReply("**Simple plan**").body).toBe("**Simple plan**");
    expect(noteFromReply("**Simple plan**").title).toBe("Simple plan");
    writer.setThoughts("Idea from my mic");
    expect(writer.reviewReply(read(), reply)).toBe(false);
    expect(get().thoughts).toBe("Idea from my mic");
    writer.clear();
    expect(writer.reviewReply(read(), reply)).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    expect(writer.appendReply()).toBe(true);
    expect(read()).toMatchObject({ title: "Show", body: "Draft\n\n" + reply.body, suki: false });
    writer.undo();
    expect(read().body).toBe("Draft");
    expect(writer.reviewReply(read(), reply)).toBe(true);
    expect(writer.apply()).toBe(true);
    expect(read()).toMatchObject({ title: "Show", body: reply.body, suki: false });
  });

  it("sends just the current text on request and applies or undoes only the proposed words", async () => {
    const { writer, edit, save, get, read, change } = setup();
    writer.open();
    writer.setThoughts("Call Anna");
    expect(save).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    writer.state.setState({ style: "checklist" });
    const suggestion = { title: "Show", body: "Draft\n\n- [ ] Call Anna" };
    const send = vi.fn(async () => ({ ...suggestion, suki: true, parentId: null, id: "overwrite" }));
    await writer.suggest(model, send);
    expect(send).toHaveBeenCalledWith({ note: { title: "Show", body: "Draft" }, style: "checklist", model, thoughts: "Call Anna" });
    expect(edit).not.toHaveBeenCalled();
    expect(get().review?.after).toMatchObject(suggestion);
    expect(writer.apply()).toBe(true);
    expect(edit).toHaveBeenCalledWith(suggestion);
    expect(read()).toMatchObject({ suki: false, id: "abc", parentId: "personal" });
    change({ version: "2" });
    writer.undo();
    expect(read().body).toBe("Draft");
    expect(get().thoughts).toBe("Call Anna");
  });

  it("keeps the transcript through errors, closing, and previewing a blank note", async () => {
    const { writer, read, get, change, edit } = setup();
    change({ title: "", body: "" });
    const send = vi.fn(async () => ({ title: "Idea", body: "Plan for Friday." }));
    await writer.suggest(model, send);
    expect(send).not.toHaveBeenCalled();
    writer.setThoughts("Um, plan for Friday");
    writer.close();
    writer.open();
    await writer.suggest(model, async () => { throw new Error("No model"); });
    expect(get().error).toBe("No model");
    expect(get().thoughts).toBe("Um, plan for Friday");
    await writer.suggest(model, send);
    writer.back();
    expect(edit).not.toHaveBeenCalled();
    expect(writer.insert()).toBe(true);
    expect(read()).toMatchObject({ title: "", body: "Um, plan for Friday" });
    writer.undo();
    expect(read().body).toBe("");
  });

  it("does not send the wrong revision during autosave or after leaving the note", async () => {
    const { writer, save, change, get } = setup();
    const send = vi.fn(async () => ({ title: "Idea", body: "Changed" }));
    const pending = deferred<boolean>();
    save.mockReturnValueOnce(pending.promise);
    const request = writer.suggest(model, send);
    change({ body: "Do not send this" });
    pending.resolve(true);
    await request;
    expect(send).not.toHaveBeenCalled();
    expect(get().error).toMatch(/latest/);
    save.mockResolvedValueOnce(false);
    await writer.suggest(model, send);
    expect(send).not.toHaveBeenCalled();
  });

  it("never applies on a moved, edited, replaced or re-shared note", async () => {
    const { writer, get, read, change, edit } = setup();
    const before = read();
    for (const p of [{ title: "New" }, { body: "New" }, { suki: true }, { version: "2" }, { id: "new" }, { parentId: null }]) {
      expect(isCurrent({ ...before, ...p }, before)).toBe(false);
    }
    const response = deferred<NoteText>();
    const request = writer.suggest(model, () => response.promise);
    await Promise.resolve();
    change({ version: "2", body: "New edit" });
    response.resolve({ title: "Idea", body: "Changed" });
    await request;
    expect(get().review?.after.body).toBe("Changed");
    expect(writer.apply()).toBe(false);
    expect(edit).not.toHaveBeenCalled();
    expect(read().body).toBe("New edit");
  });

  it("ignores late replies after cancel, allows a retry, and rejects double requests", async () => {
    const { writer, get } = setup();
    const response = deferred<NoteText>();
    const send = vi.fn(() => response.promise);
    const request = writer.suggest(model, send);
    await writer.suggest(model, send);
    expect(send).toHaveBeenCalledTimes(1);
    writer.stop();
    await writer.suggest(model, async () => ({ title: "Show", body: "New result" }));
    response.resolve({ title: "Show", body: "Outdated" });
    await request;
    expect(get().review?.after.body).toBe("New result");
    expect(get().pending).toBe(false);
  });

  it("keeps raw text separate, respects size limits and never undoes a later edit", () => {
    const { writer, read, get, change } = setup();
    writer.setThoughts("Spoken words");
    expect(writer.insert()).toBe(true);
    expect(read().body).toBe("Draft\n\nSpoken words");
    change({ body: "New edit" });
    writer.undo();
    expect(read().body).toBe("New edit");
    writer.setThoughts("🎙".repeat(25000));
    expect(writer.insert()).toBe(false);
    expect(get().error).toMatch(/too long/);
    expect(read().body).toBe("New edit");
  });
});
