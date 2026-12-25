import { useEffect, useState } from "react";
import { errorMessage } from "@emp/client";
import type { AgentJob, AgentProfile, ComparisonPlan, JobAttempt } from "@emp/protocol";
import { active, additionalQuestions, attention, currentAttempts, title } from "../lib/jobs";
import { byteCount, MAX_TRANSFER } from "../lib/transfer";
import { formatDateTime } from "../lib/time";
import { useClient, useWorkspace, useWorkspaceStore } from "../store/context";
import { isThreadAgent } from "../store/workspace";
import { ThreadDialog } from "./ThreadDialog";
import { Attempt } from "./Attempt";
import "../styles/assignments.css";

function useAssignments() {
  const client = useClient();
  const [jobs, set] = useState<AgentJob[]>();
  const [error, fail] = useState("");
  const [tick, bump] = useState(0);
  useEffect(() => {
    let current = true;
    let generation = 0;
    const refresh = () => {
      const id = ++generation;
      void client.request("jobs.list").then((items) => {
        if (current && id === generation) { set(items); fail(""); }
      }, (err) => {
        if (current && id === generation) fail(errorMessage(err));
      });
    };
    const off = client.on("jobs.changed", refresh);
    refresh();
    return () => { current = false; off(); };
  }, [client, tick]);
  const live = useWorkspace((s) => s.live);
  const questions = additionalQuestions(jobs ?? [], live);
  return { jobs, questions, error, refresh: () => bump((i) => i + 1) };
}

function AgentChoice({ label, agents, value, change }: {
  label: string; agents: AgentProfile[]; value?: AgentProfile; change(id: string): void;
}) {
  return <label>{label}
    <select className="emp-select" value={value?.id ?? ""} onChange={(e) => change(e.target.value)}>
      {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.harness}</option>)}
    </select>
    {value && <small>{value.model || "Default model"} · {value.autonomy === 3 ? "Full access" : "Autonomy " + value.autonomy + "/3"}</small>}
  </label>;
}

type ComparisonProps = {
  project: string;
  preferred?: string | null;
  initial: string;
};

function ComparisonForm({ project, preferred, initial, agents, done }: ComparisonProps & {
  agents: AgentProfile[]; done(job: AgentJob): void;
}) {
  const client = useClient();
  const folder = useWorkspace((s) => s.projects.data?.find((p) => p.id === project));
  const [documents, drafts] = useState(false);
  const [brief, edit] = useState("");
  const [plan, setPlan] = useState<ComparisonPlan>();
  const [unavailable, explain] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [tick, bump] = useState(0);
  const [a, chooseA] = useState(preferred ?? "");
  const [b, chooseB] = useState("");
  const first = agents.find((p) => p.id === a) ?? agents[0];
  const second = agents.find((p) => p.id === b) ?? agents.find((p) => p.harness !== first?.harness) ?? agents[1] ?? first;
  const tooBig = byteCount(brief) > MAX_TRANSFER;
  useEffect(() => {
    if (documents) return;
    let current = true;
    explain("");
    setPlan(undefined);
    void client.request("jobs.plan", { projectId: project }).then((v) => {
      if (current) setPlan(v);
    }, (err) => { if (current) explain(errorMessage(err)); });
    return () => { current = false; };
  }, [client, project, documents, tick]);
  async function start() {
    if (!first || !second || busy || !brief.trim() || tooBig || (!documents && !plan)) return;
    wait(true);
    fail("");
    try {
      const job = await client.request("jobs.compare", {
        projectId: project, revision: documents ? null : plan!.revision, brief, agents: [first.id, second.id],
      });
      done(job);
    } catch (e) { fail(errorMessage(e)); }
    finally { wait(false); }
  }
  return <div className="emp-job-form">
    <strong>Try two approaches</strong>
    {folder?.rootPath && <small className="emp-job-path">{folder.rootPath}</small>}
    <div className="emp-transfer-modes">
      <button type="button" className="emp-button" disabled={busy} aria-pressed={!documents} onClick={() => drafts(false)}>Code</button>
      <button type="button" className="emp-button" disabled={busy} aria-pressed={documents} onClick={() => drafts(true)}>Two drafts</button>
    </div>
    {documents ? <p>Each agent gets the brief and an empty folder for a draft. No project files are copied.</p>
      : <div className="emp-job-base">
        <div className="emp-memory__headline">
          <span>{folder?.name ?? "Project"}{plan && <code title={plan.revision}> · {plan.revision.slice(0, 10)}</code>}</span>
          <button type="button" className="emp-link" disabled={busy} onClick={() => bump((n) => n + 1)}>Refresh base</button>
        </div>
        {unavailable ? <p role="alert">{unavailable}</p> : plan ? <>
          <p>Both agents start from this commit in separate Git worktrees. Only use a trusted revision without secrets.</p>
          {plan.dirty.length ? <div className="emp-job-dirty">
            <strong>Uncommitted changes stay in your original folder</strong>
            <ul>{plan.dirty.map((path, i) => <li key={i}>{path}</li>)}
              {plan.more && <li>More changes excluded…</li>}</ul>
          </div> : <small>Working tree clean</small>}
        </> : <p>Checking the current commit…</p>}
      </div>}
    <label>Brief for both agents
      <textarea className="emp-input" rows={3} value={brief} placeholder={documents ? "What should each draft cover?" : "What should they build or improve?"}
        disabled={busy} onChange={(e) => edit(e.target.value)} />
    </label>
    {initial.trim() && !brief && <button type="button" className="emp-link" onClick={() => edit(initial)}>Use my current message</button>}
    <div className="emp-job-pair">
      <AgentChoice label="Version A" agents={agents} value={first} change={chooseA} />
      <AgentChoice label="Version B" agents={agents} value={second} change={chooseB} />
    </div>
    <p>Starts two chats with their usual permissions and usage charges. Both can access this Mac. EMP keeps both folders and leaves merging to you.</p>
    {tooBig && <p role="alert">Shorten the brief to 16 KiB.</p>}
    {error && <p role="alert">{error}</p>}
    <button className="emp-button emp-button--primary" type="button" disabled={busy || !first || !second || !brief.trim() || tooBig || (!documents && !plan)}
      onClick={() => void start()}>{busy ? "Starting…" : "Start both"}</button>
  </div>;
}

function Retry({ job, attempt, agents, cancel, done }: {
  job: AgentJob; attempt: JobAttempt; agents: AgentProfile[]; cancel(): void; done(job: AgentJob): void;
}) {
  const client = useClient();
  const [agent, choose] = useState(attempt.agentId);
  const [brief, edit] = useState(job.brief ?? "");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const selected = agents.find((a) => a.id === agent) ?? agents[0];
  async function retry() {
    if (busy || !selected || !brief.trim() || byteCount(brief) > MAX_TRANSFER) return;
    wait(true);
    try {
      done(await client.request("jobs.retry", { jobId: job.id, attemptId: attempt.id, agentId: selected.id, brief }));
    } catch (e) { fail(errorMessage(e)); }
    finally { wait(false); }
  }
  return <div className="emp-job-form">
    <strong>New attempt · {attempt.agentName}</strong>
    <p>{job.brief ? job.revision ? "A new worktree at " + job.revision.slice(0, 10) : "A new empty folder"
      : "Same working folder · " + (job.cwd ?? "unknown")}. Check any partial changes first. This starts another chat with the selected agent’s normal permissions.</p>
    <AgentChoice label="Agent" agents={agents} value={selected} change={choose} />
    <label>Instructions
      <textarea rows={4} className="emp-input" value={brief} onChange={(e) => edit(e.target.value)}
        placeholder="Explain what remains to be done" />
    </label>
    {byteCount(brief) > MAX_TRANSFER && <p role="alert">Shorten the brief to 16 KiB.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="emp-memory__actions">
      <button type="button" className="emp-button" disabled={busy} onClick={cancel}>Cancel</button>
      <button type="button" className="emp-button emp-button--primary" disabled={busy || !selected || !brief.trim() || byteCount(brief) > MAX_TRANSFER}
        onClick={() => void retry()}>Start new attempt</button>
    </div>
  </div>;
}

type ListProps = ReturnType<typeof useAssignments> & { close(): void; scope?: ComparisonProps };

function JobList({ jobs, questions, error, refresh, close, scope }: ListProps) {
  const store = useWorkspaceStore();
  const client = useClient();
  const [reviewError, setReviewError] = useState("");
  const agents = useWorkspace((s) => s.agents.data)?.filter(isThreadAgent) ?? [];
  const [selected, select] = useState<AgentJob>();
  const [retry, again] = useState<JobAttempt>();
  const [create, setCreate] = useState(false);
  const [inspect, setInspect] = useState<JobAttempt>();
  const [revision, update] = useState(0);
  const list = jobs?.filter((j) => !scope || (j.projectId === scope.project && j.brief));
  const selectedJob = list?.find((j) => j.id === selected?.id) ?? selected;
  const need = list?.filter((j) => !!attention(j)) ?? [];
  const recent = list?.filter((j) => !attention(j)) ?? [];
  const chats = scope ? [] : questions;
  const count = need.length + chats.length;
  useEffect(() => {
    const s = store.getState();
    if (!s.agents.data) void s.loadAgents();
    if (!s.projects.data) void s.loadProjects();
  }, [store]);
  function show(job?: AgentJob) {
    select(job);
    setReviewError("");
    again(undefined);
    setInspect(undefined);
    setCreate(false);
    refresh();
  }
  function row(j: AgentJob) {
    return <button type="button" key={j.id} className="emp-job-row" onClick={() => show(j)}>
      <span><strong className="emp-truncate">{j.title}</strong>
        <small>{formatDateTime(j.createdAt)} · {currentAttempts(j).map((a) => a.agentName).join(" / ")}</small>
      </span>
      <span>{title(j)}</span>
    </button>;
  }
  if (error) return <div className="emp-memory"><p role="alert">{error}</p>
    <button type="button" className="emp-link" onClick={refresh}>Try again</button></div>;
  if (!list) return <p>Loading assignments…</p>;
  if (selectedJob) {
    const current = currentAttempts(selectedJob);
    const older = selectedJob.attempts.filter((a) => !current.includes(a));
    return <div className="emp-memory emp-jobs">
      <div className="emp-memory__headline">
        <button type="button" className="emp-link" onClick={() => show()}>Back to {scope ? "comparisons" : "jobs"}</button>
        <button type="button" className="emp-link" onClick={() => { refresh(); update((r) => r + 1); }}>Refresh</button>
      </div>
      <strong>{selectedJob.title}</strong>
      {selectedJob.brief && <details><summary>Original brief{selectedJob.revision && " · " + selectedJob.revision.slice(0, 10)}</summary>
        <p className="emp-job-brief">{selectedJob.brief}</p></details>}
      {retry ? <Retry key={retry.id} job={selectedJob} attempt={retry} agents={agents} cancel={() => again(undefined)} done={show} /> : <>
        <div className={selectedJob.brief && !inspect ? "emp-job-detail emp-job-pair" : "emp-job-detail"}>
          {(inspect ? [inspect] : current).map((a) => <Attempt key={a.id} attempt={a} job={selectedJob} refresh={revision} close={close}
            canChoose={!inspect && !current.some(active)} retry={inspect ? undefined : again} done={show} />)}
        </div>
        {inspect ? <button className="emp-link" type="button" onClick={() => setInspect(undefined)}>Current attempts</button>
          : older.length > 0 && <details><summary>Earlier attempts · {older.length}</summary>
            {older.map((a) => <button type="button" key={a.id} className="emp-job-row" onClick={() => setInspect(a)}>
              {a.agentName} · Attempt {a.number} · {a.stage}</button>)}
          </details>}
        {attention(selectedJob) && !current.some(active) && <div className="emp-memory__actions">
          <button type="button" className="emp-link" onClick={() => void client.request("jobs.reviewed",
            { jobId: selectedJob.id, attemptId: selectedJob.attempts.at(-1)!.id }).then(() => show(), (err) => setReviewError(errorMessage(err)))}>
            Mark reviewed</button>
          {reviewError && <p role="alert">{reviewError}</p>}
        </div>}
        {selectedJob.brief && <p>Choosing records your preference. Both folders stay available. No files are merged or deleted.</p>}
      </>}
    </div>;
  }
  const form = !!scope && (create || !list.length);
  return <div className="emp-memory emp-jobs">
    {scope && list.length > 0 && <button type="button" className="emp-button" onClick={() => setCreate(!create)}>
      {create ? "Back to comparisons" : "Try two approaches"}</button>}
    {scope && form ? <ComparisonForm {...scope} done={show} agents={agents} /> : <>
      {count > 0 && <section><strong>Needs you · {count}</strong>
        {chats.map((q) => <button type="button" key={q.id} className="emp-job-row" onClick={() => {
          close();
          store.getState().setSukiOpen(false);
          void store.getState().openThread(q.id);
        }}>
          <span><strong className="emp-truncate">{q.question}</strong><small>{q.name}</small></span>
          <span>Answer in chat</span>
        </button>)}
        {need.map(row)}
      </section>}
      {recent.length > 0 && <section><strong>Recent</strong>{recent.map(row)}</section>}
      {!list.length && !count && <p>Tasks you give Suki and comparisons you start from a project will appear here.</p>}
    </>}
  </div>;
}

export function ProjectComparisons(props: ComparisonProps & { close(): void }) {
  const assignments = useAssignments();
  return <JobList {...assignments} scope={props} close={props.close} />;
}

export function SukiAssignments() {
  const [open, show] = useState(false);
  const assignments = useAssignments();
  const count = (assignments.jobs?.filter(attention).length ?? 0) + assignments.questions.length;
  const close = () => show(false);
  return <>
    <button type="button" className="emp-memory-button" title="Assignments and comparisons" onClick={() => show(true)}
      data-used={!!count || undefined}>{count ? "Jobs · " + count : "Jobs"}</button>
    {open && <ThreadDialog title="Jobs" close={close}><div className="emp-thread-editor">
      <JobList {...assignments} close={close} />
    </div></ThreadDialog>}
  </>;
}
