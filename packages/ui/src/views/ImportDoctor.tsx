import { useEffect, useRef } from "react";
import type { ImportSourceKind } from "@emp/protocol";
import { ErrorState, HarnessBadge, LoadingState } from "../components/common";
import { IconRefresh, IconSuki } from "../components/icons";
import { useCompact } from "../components/PhoneSheet";
import { shortPath } from "../lib/format";
import { formatDuration, formatRelative } from "../lib/time";
import { useWorkspace } from "../store/context";
import { summarizeImport } from "../store/workspace";

const SOURCE_NAMES: Record<ImportSourceKind, string> = {
  pi: "pi", hermes: "Hermes", claude: "Claude Code", codex: "Codex", orion: "Orion Terminal", antigravity: "Antigravity",
};

export function ImportDoctor() {
  const compact = useCompact();
  const report = useWorkspace((s) => s.doctor.data);
  const setWelcome = useWorkspace((s) => s.setWelcome);
  return (
    <section className="emp-page" data-orion-ui="panel" aria-label="Sources">
      <div className="emp-toolbar emp-toolbar--page" data-orion-ui="toolbar">
        <div className="emp-toolbar__row">
          <h2 className="emp-heading emp-heading--lg" data-orion-ui="title">Sources</h2>
          <span className="emp-row__spacer" />
          <button type="button" className="emp-button" onClick={() => setWelcome(true)}><IconSuki />Set up Suki</button>
        </div>
      </div>
      <div className="emp-page__body">
        <HistoryImport />
        {report && (
          <>
            <div className="emp-block">
              <h3 className="emp-subheading" data-orion-ui="title">
                Agent programs
              </h3>
              <div className="emp-source-scroll">
              <table className="emp-table emp-programs-table">
                <thead>
                  <tr>
                    <th>Harness</th>
                    <th>Installed</th>
                    <th>Version</th>
                    <th>Path</th>
                  </tr>
                </thead>
                <tbody>
                  {report.harnesses.map((h) => (
                    <tr key={h.harness}>
                      <td>
                        <HarnessBadge harness={h.harness} />
                      </td>
                      <td>
                        <span className="emp-flag" data-ok={h.installed}>
                          <span className="emp-dot" data-state={h.installed ? "ready" : undefined} aria-hidden="true" />
                          {h.installed ? "Installed" : "Missing"}
                        </span>
                      </td>
                      <td className="emp-cell-clip" title={h.version ?? undefined}>
                        {h.version ? h.version.split(/\s+[·(]/)[0] : "—"}
                      </td>
                      <td className="emp-mono" title={h.path ?? undefined}>
                        {h.path ? shortPath(h.path, compact ? Infinity : 44) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>

            <div className="emp-note">empd {report.daemonVersion} · <span className="emp-mono" title={report.dataDir}>{shortPath(report.dataDir)}</span></div>
          </>
        )}
      </div>
    </section>
  );
}

/** One selection and import flow for setup and Sources. Counts refer to EMP’s index. */
export function HistoryImport({ welcome = false }: { welcome?: boolean }) {
  const compact = useCompact();
  const doctor = useWorkspace((s) => s.doctor);
  const connected = useWorkspace((s) => s.connection.state === "ready");
  const now = useWorkspace((s) => s.now);
  const loadDoctor = useWorkspace((s) => s.loadDoctor);
  const runImport = useWorkspace((s) => s.runImport);
  const importRun = useWorkspace((s) => s.importRun);
  const setWelcome = useWorkspace((s) => s.setWelcome);
  const picked = useWorkspace((s) => s.importSelection);
  const setPicked = useWorkspace((s) => s.setImportSelection);
  const sources = doctor.data?.sources ?? [];
  const found = sources.filter((s) => s.found).map((s) => s.source);
  const selected = found.filter((kind) => !picked || picked.includes(kind));
  const all = selected.length === found.length;
  const { running, report, error, lines } = importRun;
  const latest = lines[lines.length - 1];
  const failed = report?.sources.filter((s) => s.error) ?? [];
  const complete = !!report && !failed.length;
  const imported = complete && report.sources.length === selected.length && report.sources.every((s) => selected.includes(s.source));
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <section className="emp-history" aria-label="Import chats">
      <div className="emp-setup-row">
        <h2 className="emp-heading">Import your chats</h2>
        <span className="emp-row__spacer" />
        <button type="button" className="emp-button emp-button--ghost" disabled={!connected || doctor.status === "loading" || running} onClick={() => void loadDoctor()}>
          <IconRefresh />Refresh
        </button>
      </div>
      <p>Choose chats and agents to index locally. EMP refreshes imported sources on startup and leaves the originals in place.</p>
      {!connected && <LoadingState label="Waiting for a connection…" />}
      {connected && !doctor.data && doctor.status !== "error" && <LoadingState label="Looking for chat history…" />}
      {doctor.status === "error" && <ErrorState message={doctor.error ?? "Couldn’t check sources."} onRetry={() => void loadDoctor()} />}
      {doctor.data && found.length === 0 && <p role="status">No local chat history found. You can check again later in Sources.</p>}
      {sources.length > 0 && (!welcome || found.length > 0) && (
        <div className="emp-source-list">
          <div className="emp-setup-row emp-source-list__summary">
            <span>{selected.length} of {found.length} available source{found.length === 1 ? "" : "s"} selected</span>
            <span className="emp-row__spacer" />
            <button type="button" className="emp-link" disabled={running || !found.length} onClick={() => setPicked(all ? [] : found)}>{all ? "Clear selection" : "Select all"}</button>
          </div>
          {sources.filter((s) => !welcome || s.found).map((s) => {
            const checked = selected.includes(s.source);
            const name = SOURCE_NAMES[s.source];
            return (
              <label className="emp-source" key={s.source} data-missing={!s.found || undefined} data-checked={checked || undefined}>
                <input type="checkbox" aria-label={name} disabled={!s.found || running} checked={checked}
                  onChange={() => setPicked(checked ? selected.filter((k) => k !== s.source) : [...selected, s.source])} />
                <span className="emp-source__identity">
                  <strong>{name}</strong>
                  {!welcome && s.paths.map((path) => <span className="emp-mono emp-truncate" key={path} title={path}>{shortPath(path, compact ? Infinity : 58)}</span>)}
                </span>
                <span className="emp-source__status" title={s.lastImportAt ? new Date(s.lastImportAt).toLocaleString() : undefined}>
                  {!s.found ? "Not found" : !s.lastImportAt ? "Ready to import" : `${s.threadCount.toLocaleString()} in EMP · ${formatRelative(s.lastImportAt, now)}`}
                  {!welcome && s.found && <span>{s.agentCount} agent{s.agentCount === 1 ? "" : "s"}</span>}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {running && <p role="status">{latest ? `${SOURCE_NAMES[latest.source]} · ${latest.message}` : "Starting import…"}</p>}
      {error && <ErrorState message={error} />}
      {report && <p role="status"><strong>{complete ? "Import complete" : "Import finished with errors"}</strong> · {summarizeImport(report)}</p>}
      {failed.map((s) => <div className="emp-text-error" role="alert" key={s.source}>{SOURCE_NAMES[s.source]} · {s.error}</div>)}
      {(report || lines.length > 0) && (
        <details className="emp-import-details">
          <summary>Import details</summary>
          <div className="emp-source-scroll">
            {importRun.lines.length > 0 && (
              <div ref={logRef} className="emp-log emp-mono" role="log" aria-live="polite">
                {importRun.lines.map((l) => (
                  <div key={l.id}>
                    <span className="emp-log__source">[{l.source}]</span> {l.message}
                  </div>
                ))}
              </div>
            )}
            {importRun.report && (
              <table className="emp-table emp-report-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Seen</th>
                    <th>New</th>
                    <th>Updated</th>
                    <th>Unchanged</th>
                    <th>Agents</th>
                    <th>Skipped</th>
                    <th>Time</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {importRun.report.sources.map((s) => (
                    <tr key={s.source}>
                      <td>{SOURCE_NAMES[s.source]}</td>
                      <td data-label="Seen">{s.stats.threadsSeen}</td>
                      <td data-label="New">{s.stats.threadsAdded}</td>
                      <td data-label="Updated">{s.stats.threadsUpdated}</td>
                      <td data-label="Unchanged">{s.stats.threadsUnchanged}</td>
                      <td data-label="Agents">{s.stats.agentsSeen}</td>
                      <td data-label="Skipped">{s.stats.skipped}</td>
                      <td data-label="Time">{formatDuration(s.durationMs)}</td>
                      <td data-label="Result">
                        {s.error ? (
                          <span className="emp-text-error">{s.error}</span>
                        ) : s.stats.warnings.length ? (
                          <span title={s.stats.warnings.join("\n")}>{s.stats.warnings.length} warnings</span>
                        ) : (
                          "ok"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </details>
      )}
      <div className="emp-setup-row emp-history__actions">
        {welcome && <button type="button" className={imported ? "emp-button emp-button--primary" : "emp-button emp-button--ghost"} onClick={() => setWelcome(false)}>
          {complete || running || !found.length ? "Continue to EMP" : "Skip for now"}
        </button>}
        {(!welcome || !imported) && (
          <button type="button" className="emp-button emp-button--primary" data-orion-ui="button"
            disabled={running || !connected || !selected.length} onClick={() => void runImport(selected)}>
            {running ? "Importing…" : error || failed.length ? "Retry import" : "Import chats"}
          </button>
        )}
      </div>
    </section>
  );
}
