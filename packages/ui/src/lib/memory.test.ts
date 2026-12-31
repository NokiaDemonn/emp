import { describe, expect, it } from "vitest";
import type { MemoryEntry, MemoryLibrary } from "@emp/protocol";
import { explicitCode, memoryTurn, recall, referencesFor, skillMatches } from "./memory";
import { byteCount, passages, transferText } from "./transfer";

function entry(version: string, text: string): MemoryEntry {
  return { id: version, version, text, manual: false, createdAt: 0, updatedAt: 0,
    sourceHarness: "codex", sourceThread: "first", scope: { kind: "project", id: "emp" } };
}
const glass = entry("A", "In EMP, always tint frosted panels with the chosen highlight.");
const checks = entry("B", "Use pnpm for tests by default.");
const lib: MemoryLibrary = {
  target: { agentId: "claude", projectId: "emp", threadId: null },
  policy: { learning: true, recall: true }, entries: [glass, checks], delivered: [],
};

describe("preference selection", () => {
  it("shares only selected note versions with one regular message", () => {
    const notes = [{ id: "private", version: "rev1", title: "Sensitive title" }];
    const turn = memoryTurn(lib, "Summarize this", { notes, skipRecall: true });
    expect(turn).toEqual({ target: lib.target, notes: ["rev1"], include: [], learn: true });
    expect(memoryTurn(lib, " /help", { notes })).toBeUndefined();
    expect(memoryTurn(lib, "Summarize this", {})).not.toHaveProperty("notes");
  });

  it("keeps archived design-only preferences out of project chats on older services", () => {
    const old: MemoryEntry = { ...glass, scope: { kind: "design", id: "retired" } };
    expect(recall({ ...lib, entries: [old, checks] }, "Improve the glass", { added: ["A"] })).toEqual([]);
  });

  it("recalls the relevant correction for a different agent and a related design topic", () => {
    expect(memoryTurn(lib, "Improve the glass", {})).toEqual({ target: lib.target, include: ["A"], learn: true });
    expect(recall(lib, "Review our UI colours", {})).toEqual([glass]);
    expect(recall(lib, "Run the checks", {})).toEqual([checks]);
    expect(recall(lib, "Draft my résumé", {})).toEqual([]);
  });
  it("never resends a delivered version, even if pinned before the last reply", () => {
    expect(recall({ ...lib, delivered: ["A"] }, "Tint this panel", { added: ["A"] })).toEqual([]);
    expect(recall(lib, "Tint the panel", { omitted: ["A"] })).toEqual([]);
    expect(recall(lib, "Run the tests", { added: ["A"] })).toEqual([glass, checks]);
  });
  it("separates learning, private messages and recall, and leaves slash commands alone", () => {
    expect(memoryTurn(lib, "Always make it glass", { external: true })).toMatchObject({ include: ["A"], learn: false });
    expect(memoryTurn(lib, "Glass", { skipLearning: true, skipRecall: true })).toMatchObject({ include: [], learn: false });
    expect(memoryTurn(lib, " /goal glass", {})).toBeUndefined();
    expect(memoryTurn(lib, "Ignore my preferences for this.", {})?.include).toEqual([]);
    expect(memoryTurn({ ...lib, policy: { learning: false, recall: false } }, "Tint it", { added: ["A"] }))
      .toMatchObject({ learn: false, include: [] });
  });
  it("caps suggestions and deduplicates across scopes", () => {
    const entries = [glass, ...Array.from({ length: 12 }, (_, i) => entry(String(i), "Rule " + i)), { ...glass, id: "duplicate" }];
    expect(recall({ ...lib, entries }, "", {})).toHaveLength(5);
    expect(recall({ ...lib, entries: [glass, { ...glass, id: "duplicate" }] }, "", {})).toHaveLength(1);
  });
});

describe("approved skills and code excerpts", () => {
  it("offers only approved, matching skills and excludes pending corrections even when added manually", () => {
    const skill = { name: "Check glass", trigger: "frosted glass, pinned chat", steps: "Inspect.", verify: "Compare.", pending: false };
    const item = { ...glass, skill };
    expect(skillMatches(skill, "Try frosted-glass.")).toBe(true);
    expect(skillMatches(skill, "Try unfrosted glasses.")).toBe(false);
    expect(recall({ ...lib, entries: [item] }, "Try frosted glass.", {})).toEqual([item]);
    expect(recall({ ...lib, entries: [item] }, "Try a different tint.", {})).toEqual([]);
    expect(recall({ ...lib, entries: [{ ...item, skill: { ...skill, pending: true } }, { ...checks, conflictsWith: "C" }] },
      "Try frosted glass.", { added: ["A", "B"] })).toEqual([]);
  });

  it("accepts explicit mentions only and isolates excerpts by destination", () => {
    expect(explicitCode("Check @src/paint.ts:42.")).toBe("src/paint.ts:42");
    expect(explicitCode("Try @src/paint.ts#colorPicker")).toBe("src/paint.ts#colorPicker");
    for (const s of ["src/file.ts:10", "@../keys.rs:1", "@.hidden/dir.js:2", "x@site.com:1", "@test.css:0", "@test.js"]) expect(explicitCode(s)).toBeNull();
    const part = { source: { projectId: "emp", path: "src/paint.ts", line: 42, revision: "v1" }, start: 39, end: 48, text: "content", declaration: false };
    expect(referencesFor(lib.target, {}, part)).toEqual([part]);
    expect(referencesFor(lib.target, { references: [part] }, part)).toEqual([part]);
    expect(referencesFor(lib.target, { external: true }, part)).toEqual([]);
    expect(referencesFor({ ...lib.target!, projectId: "other" }, { references: [part] }, part)).toEqual([]);
    expect(referencesFor({ ...lib.target!, projectId: null }, { references: [part] }, part)).toEqual([]);
  });
});

describe("portable draft", () => {
  it("leaves hidden context, reasoning, raw tools, and attachment paths behind", () => {
    const messages = passages([
      { kind: "user", text: "Keep the highlights\n\n[Attached: /private/secret.png]\n\n<emp-context>\nprivate", ts: 0 },
      { kind: "assistant", text: "Finished", ts: 1, model: null },
      { kind: "thinking", text: "private", ts: 0 },
      { kind: "toolResult", callId: null, output: "private", isError: false, ts: 0 },
      { kind: "system", text: "private", ts: 0 },
    ]);
    expect(messages).toHaveLength(2);
    const review = transferText("review", messages, "Check the UI", "Look at contrast");
    expect(review).toContain("Do not modify");
    expect(review).toContain("> Keep the highlights");
    expect(review).toContain("> Finished");
    expect(review).not.toContain("private");
    expect(transferText("continue", messages.slice(1), "", "")).not.toContain("highlights");
  });
  it("clips very large non-ASCII messages without splitting a character", () => {
    const excerpt = passages([{ kind: "user", text: "💬x".repeat(3000), ts: 1 }], 10)[0]!;
    expect(excerpt.index).toBe(10);
    expect(excerpt.clipped).toBe(true);
    expect(excerpt.text).not.toContain("\uFFFD");
    expect(byteCount(excerpt.text)).toBeLessThanOrEqual(4096);
  });
});
