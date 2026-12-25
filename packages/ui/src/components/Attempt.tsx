import { useEffect, useState } from "react";
import { errorMessage } from "@emp/client";
import type { AgentJob, ContextUsage, JobAttempt, JobPreview, TurnReport } from "@emp/protocol";
import { active, jobLabels, version } from "../lib/jobs";
import { formatDateTime } from "../lib/time";
import { useClient, useHost, useWorkspaceStore } from "../store/context";
import { Report } from "./ProjectTools";
import { ConfirmButton } from "./controls";

type Props = {
  attempt: JobAttempt;
  job: AgentJob;
  refresh: number;
  canChoose: boolean;
  retry?(a: JobAttempt): void;
  done(job: AgentJob): void;
  close(): void;
};

export function Attempt({ attempt: a, job, refresh, canChoose, retry, done, close }: Props) {
  const client = useClient();
  const host = useHost();
  const store = useWorkspaceStore();
  const [preview, show] = useState<JobPreview>();
  const [reports, setReports] = useState<TurnReport[]>();
  const [usage, setUsage] = useState<ContextUsage | null>();
  const [error, fail] = useState("");
  const [loading, wait] = useState(false);
  const [copied, copy] = useState(false);
  const [busy, block] = useState(false);
  const isPair = !!job.brief;
  const id = a.threadId;
  const port = a.previewPort;
  const picked = job.chosen === a.id;
  useEffect(() => {
    let current = true;
    fail("");
    copy(false);
    if (id) {
      void client.request("work.recent", { threadId: id }).then((items) => {
        if (current) setReports(items);
      }, () => { if (current) setReports([]); });
      void client.request("threads.context", { threadId: id }).then((result) => {
        if (current) setUsage(result);
      }, () => { if (current) setUsage(null); });
    }
    if (isPair && a.stage !== "preparing") {
      wait(true);
      void client.request("jobs.preview", { jobId: job.id, attemptId: a.id }).then((v) => {
        if (current) show(v);
      }, (err) => {
        if (current) { show(undefined); fail(errorMessage(err)); }
      }).finally(() => { if (current) wait(false); });
    }
    return () => { current = false; };
  }, [a.id, a.stage, id, isPair, client, job.id, refresh]);
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    block(true);
    fail("");
    try { await fn(); }
    catch (err) { fail(errorMessage(err)); }
    finally { block(false); }
  }
  function chat() {
    if (!id) return;
    close();
    store.getState().setSukiOpen(false);
    void store.getState().openThread(id);
  }
  const review = async () => {
    if (!id) return;
    const thread = await client.request("threads.get", { threadId: id });
    close();
    store.getState().setSukiOpen(false);
    store.getState().setThreadEditor({ thread, mode: "review", folder: preview?.folder ?? job.cwd ?? undefined });
  };
  const visit = async () => {
    if (!port || !preview || !host.openExternal) return;
    const servers = await client.request("servers.list");
    if (!servers.some((s) => s.ports.includes(port) && s.cwd && (s.cwd === preview.folder || s.cwd.startsWith(preview.folder + "/"))))
      throw new Error("No preview is running in this folder on that port. Ask the agent in its chat to start one.");
    if (host.preview) {
      close();
      store.getState().closeSettings();
      store.getState().openPreview({ kind: "web", value: "http://127.0.0.1:" + port });
    } else if (await host.openExternal("http://127.0.0.1:" + port) === false) throw new Error("Could not open the browser.");
  };
  return <div className="emp-job-attempt" data-picked={picked || undefined}>
    <div className="emp-memory__headline">
      <strong>{version(job, a)}</strong>
      <span data-status={a.stage}>{picked ? "Chosen" : jobLabels[a.stage]}</span>
    </div>
    <small>Attempt {a.number}</small>
    {a.steps.length > 0 && <details className="emp-job-steps">
      <summary>{a.steps[a.steps.length - 1]?.summary}</summary>
      {a.steps.map((s, i) => <p key={i}>{formatDateTime(s.at)} · {s.summary}</p>)}
    </details>}
    {id && <div className="emp-memory__actions">
      <button type="button" className="emp-link" onClick={chat}>{a.stage === "blocked" ? "Answer in chat" : "Open chat"}</button>
      {a.stage === "replied" && (!isPair || preview) && <button type="button" className="emp-link"
        onClick={() => void act(review)} disabled={busy}>Independent review</button>}
    </div>}
    {loading && <p>Reading this version…</p>}
    {preview && <>
      <p className="emp-job-summary">{preview.summary}</p>
      {preview.patch && <details className="emp-job-preview" open={!job.revision}>
        <summary>{job.revision ? "View changes" : "Read draft"}</summary>
        <pre>{preview.patch}</pre>
        <div className="emp-memory__actions">
          {host.clipboard && <button type="button" className="emp-link" disabled={busy} onClick={() => void act(async () => {
            await host.clipboard?.write(preview.patch);
            copy(true);
          })}>{copied ? "Copied" : "Copy text"}</button>}
          {host.download && !preview.limited && <button type="button" className="emp-link" disabled={busy} onClick={() => void act(async () => {
            await host.download?.("EMP-" + (a.slot ? "B" : "A") + (job.revision ? ".patch" : ".md"), new Blob([preview.patch], { type: "text/plain" }));
          })}>{job.revision ? "Save patch" : "Save draft"}</button>}
        </div>
      </details>}
      {preview.limited && <p>Partial preview. Some files are private, too large or unsupported.</p>}
      <details className="emp-job-folder">
        <summary>Working folder</summary>
        <code>{preview.folder}</code>
        {host.openFile && <button className="emp-link" type="button" disabled={busy} onClick={() => void act(async () => {
          await host.openFile?.(preview.folder, true);
        })}>Show in Finder</button>}
      </details>
      {port && (host.openExternal && host.kind === "emp-desktop"
        ? <button type="button" className="emp-link" disabled={busy} onClick={() => void act(visit)}>Open local preview · {port}</button>
        : <small>Suggested preview port · {port}</small>)}
    </>}
    {reports?.[0] ? <Report data={reports[0]} /> : id && !active(a) && <p>No checks recorded.</p>}
    {id && <small>{usage ? (usage.model ? usage.model + " · " : "") + usage.used.toLocaleString() + " context tokens" : "Usage unavailable"} · Cost unavailable</small>}
    {error && <p role="alert">{error}</p>}
    {retry && !job.chosen && !active(a) && <div className="emp-memory__actions">
      {isPair && a.stage === "replied" && id && <ConfirmButton className="emp-button emp-button--primary"
        disabled={!canChoose || busy || loading} label={"Choose " + (a.slot ? "B" : "A")} confirm="Record choice"
        onConfirm={() => void act(async () => done(await client.request("jobs.choose", { jobId: job.id, attemptId: a.id })))} />}
      <button type="button" className="emp-link" disabled={busy} onClick={() => retry(a)}>Retry…</button>
    </div>}
  </div>;
}
