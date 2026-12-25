import { describe, expect, it } from "vitest";
import type { AgentJob, JobAttempt, JobStage, TurnReport } from "@emp/protocol";
import { additionalQuestions, attention, currentAttempts, title } from "./jobs";
import { evidenceText, passages } from "./transfer";

function attempt(slot: number, number: number, stage: JobStage): JobAttempt {
  const id = slot + "-" + number;
  return { id, slot, number, stage, threadId: id, agentId: "profile", agentName: "Alice", previewPort: null, steps: [] };
}
function job(...attempts: JobAttempt[]): AgentJob {
  return { id: "task", coordinatorId: null, projectId: "work", title: "A second version", brief: "Compare",
    revision: "base", createdAt: 1234, attempts, chosen: null, reviewed: false, cwd: null };
}

describe("assignment history", () => {
  it("orders by slot and attempt number, ignoring an obsolete blocker or late answer", () => {
    const latest = attempt(0, 2, "replied");
    const other = attempt(1, 2, "running");
    const work = job(other, latest, attempt(0, 1, "blocked"), attempt(1, 1, "replied"));
    expect(currentAttempts(work)).toEqual([latest, other]);
    expect(attention(work)).toBe("");
    other.stage = "replied";
    expect(attention(work)).toBe("Choose a version");
    expect(attention({ ...work, reviewed: true })).toBe("");
    expect(title({ ...work, chosen: latest.id })).toBe("Chose A");
  });

  it("keeps follow-up questions visible without duplicating an active blocker", () => {
    const a = attempt(0, 1, "blocked");
    const b = attempt(1, 1, "replied");
    const q = { id: "1", title: "Pick one", kind: "select" as const, options: ["a", "b"], message: null, placeholder: null, prefill: null };
    const waiting = { questions: [q] };
    const extra = additionalQuestions([job(a, b)], {
      [a.id]: waiting, [b.id]: waiting, "pending:temp": waiting, closed: { questions: [] }, another: waiting,
    });
    expect(extra.map((e) => e.id)).toEqual([b.id, "another"]);
    expect(extra[0]?.name).toBe("B · Alice");
  });

  it("keeps a pending question ahead of interruptions or errors", () => {
    const a = attempt(0, 1, "interrupted");
    const b = attempt(1, 1, "blocked");
    expect(attention(job(a, b))).toBe("Answer");
    b.stage = "failed";
    expect(attention(job(a, b))).toBe("Check interrupted work");
    expect(attention({ ...job(attempt(0, 1, "replied")), brief: null })).toBe("");
  });
});

describe("portable observations", () => {
  it("uses the latest file changes and preserves missing and stale evidence", () => {
    const base: TurnReport = { id: "id", at: 0, inputBytes: 30, contextBytes: 0, contextLimit: 100, attachments: 0,
      preferences: 0, checks: [], references: [], repeatedFailures: 0, stopped: false, failed: false };
    const latest = { ...base, changes: { total: 3, added: ["view.ts"], removed: ["test.ts"], edited: ["docs.ts"] } };
    expect(evidenceText([base])).toBe("");
    expect(evidenceText([latest])).toContain("No check observed");
    const message = evidenceText([latest, { ...base, checks: [{ label: "npm test", result: "passed", freshness: "stale" }] }]);
    expect(message).toContain("npm test · passed · stale");
    expect(message).toContain("Edited docs.ts");
    expect(message).toContain("Removed test.ts");
  });
  it("keeps the current request intact without adding attachment paths", () => {
    const text = "Words and 🎨".repeat(800);
    const latest = passages([
      { kind: "user", text, ts: 5 },
      { kind: "user", text: text + "\n\n[Attached: /private/draft.png]", ts: 7 },
    ], 0, true);
    expect(latest[0]!.clipped).toBe(true);
    expect(latest[1]).toMatchObject({ clipped: false, text });
  });
});
