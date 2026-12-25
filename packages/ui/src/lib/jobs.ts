import type { AgentJob, JobAttempt, JobStage, LiveThread } from "@emp/protocol";

export function active(a: JobAttempt) {
  return a.stage === "preparing" || a.stage === "running" || a.stage === "blocked";
}

export const jobLabels: Record<JobStage, string> = {
  preparing: "Preparing",
  running: "Running",
  blocked: "Needs an answer",
  replied: "Replied",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
};

export function currentAttempts(job: AgentJob) {
  const slots = new Map<number, JobAttempt>();
  for (const a of job.attempts) {
    if ((slots.get(a.slot)?.number ?? 0) < a.number) slots.set(a.slot, a);
  }
  return [...slots.values()].sort((a, b) => a.slot - b.slot);
}

export function attention(job: AgentJob) {
  if (job.chosen || job.reviewed) return "";
  const attempts = currentAttempts(job);
  if (attempts.some((a) => a.stage === "blocked")) return "Answer";
  if (attempts.some((a) => a.stage === "interrupted")) return "Check interrupted work";
  if (attempts.some((a) => a.stage === "failed")) return "Check failure";
  if (job.brief && !attempts.some(active) && attempts.some((a) => a.stage === "replied")) return "Choose a version";
  return "";
}

/** Normal follow-ups can ask a new question in an already finished assignment.
 * Keep it actionable without changing the result of the original attempt. */
export function additionalQuestions(jobs: AgentJob[], live: Record<string, Pick<LiveThread, "questions">>) {
  const blocked = new Set(jobs.flatMap(currentAttempts).filter((a) => a.stage === "blocked").map((a) => a.threadId));
  const names = new Map(jobs.flatMap((j) => j.attempts.map((a) => [a.threadId, version(j, a)] as const)));
  return Object.entries(live).flatMap(([id, { questions }]) => {
    const q = questions[0];
    if (!q || id.startsWith("pending:") || blocked.has(id)) return [];
    return [{ id, name: names.get(id) ?? "Chat", question: q.title || "Question for you" }];
  });
}

export function version(job: AgentJob, a: JobAttempt) {
  return (job.brief ? (a.slot === 0 ? "A" : "B") + " · " : "") + a.agentName;
}

export function title(job: AgentJob) {
  if (job.chosen) return "Chose " + (job.attempts.find((a) => a.id === job.chosen)?.slot === 0 ? "A" : "B");
  return attention(job) || currentAttempts(job).map((a) => jobLabels[a.stage]).join(" · ");
}
