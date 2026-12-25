import { useEffect, useState } from "react";
import { CommandCard } from "../components/ChatCards";
import { ErrorState, HarnessBadge, LoadingState } from "../components/common";
import { IconRefresh, IconSuki } from "../components/icons";
import { useWorkspace } from "../store/context";
import { agentDraft, coordinatorAgent } from "../store/workspace";
import { HistoryImport } from "./ImportDoctor";

/** First launch and Sources → Set up Suki share this page. No chat or import is sent on mount. */
export function Welcome() {
  const ready = useWorkspace((s) => s.connection.state === "ready");
  const loadDoctor = useWorkspace((s) => s.loadDoctor);
  useEffect(() => {
    if (ready) void loadDoctor();
  }, [ready, loadDoctor]);

  return (
    <section className="emp-page emp-welcome" aria-label="Set up EMP">
      <div className="emp-page__body">
        <div className="emp-welcome__content">
          <header className="emp-welcome__head">
            <span className="emp-welcome__face"><IconSuki /></span>
            <div>
              <h1>Hi, I’m Suki</h1>
              <p>I can find a past chat, start an agent, or check on work in progress.</p>
            </div>
          </header>
          <SukiSetup />
          <HistoryImport welcome />
        </div>
      </div>
    </section>
  );
}

function SukiSetup() {
  const agent = useWorkspace(coordinatorAgent);
  const agents = useWorkspace((s) => s.agents);
  const loadAgents = useWorkspace((s) => s.loadAgents);
  const installed = useWorkspace((s) => s.doctor.data?.harnesses.find((h) => h.harness === agent?.harness)?.installed);
  const loadModels = useWorkspace((s) => s.loadModels);
  const profile = agent?.harness === "hermes" ? agent.harnessProfile : null;
  const models = useWorkspace((s) => s.models[`${agent?.harness}:${profile ?? ""}`]);
  const save = useWorkspace((s) => s.saveAgent);
  const saving = useWorkspace((s) => s.agentEdit.saving);
  const saveError = useWorkspace((s) => s.agentEdit.error);
  const run = useWorkspace((s) => s.runCommand);
  const signingIn = useWorkspace((s) => !!s.commandCards.suki);
  const sukiOpen = useWorkspace((s) => s.suki.open);
  const error = useWorkspace((s) => s.suki.error);
  const [pick, setPick] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (agent && installed !== false) void loadModels(agent.harness, profile);
  }, [agent, installed, profile, loadModels]);

  if (!agent && (agents.status === "loading" || agents.status === "idle")) return <LoadingState label="Checking Suki’s profile…" />;
  if (!agent) return <ErrorState message={agents.error ?? "Suki’s profile is unavailable. Restart EMP and try again."} onRetry={() => void loadAgents()} />;

  const options = models?.data ?? [];
  const value = pick ?? agent.model ?? "";
  const known = options.find((m) => m.id === value);
  const signIn = agent.harness === "pi" && models?.status === "ready" && !known;
  const changed = !!pick && pick !== agent.model;
  const refresh = () => void loadModels(agent.harness, profile, "probe");
  const apply = async () => {
    if (!known) return;
    const effort = agent.effort && known.efforts?.includes(agent.effort) ? agent.effort : null;
    if (await save({ ...agentDraft(agent), model: known.id, effort })) {
      setPick(null);
      setSaved(true);
    }
  };

  return (
    <div className="emp-welcome__model">
      <div className="emp-setup-row">
        <strong>Suki’s model</strong>
        <HarnessBadge harness={agent.harness} />
        <select className="emp-select" aria-label="Suki’s default model" value={value} disabled={saving || !options.length}
          onChange={(e) => { setPick(e.target.value); setSaved(false); }}>
          {!known && <option value={value}>{value || "Default model"}</option>}
          {options.map((m) => <option key={m.id} value={m.id}>{m.group ? `${m.group} · ` : ""}{m.label}</option>)}
        </select>
        <button type="button" className="emp-icon-button" disabled={models?.status === "loading"} title="Refresh models" aria-label="Refresh models" onClick={refresh}>
          <IconRefresh />
        </button>
        {changed && <button type="button" className="emp-button" disabled={!known || saving} onClick={() => void apply()}>{saving ? "Saving…" : "Save model"}</button>}
      </div>
      {saved && <p role="status">Saved for new Suki conversations.</p>}
      {changed && saveError && <ErrorState message={saveError} />}
      {installed === false ? (
        <p role="status">EMP couldn’t find {agent.harness}. Install it or change Suki’s agent in Agents. You can still import chats.</p>
      ) : models?.status === "error" ? (
        <ErrorState message={models.error ?? "Couldn’t load models."} onRetry={refresh} />
      ) : signIn && !signingIn ? (
        <p>Choose an available model or <button type="button" className="emp-link" onClick={() => void run("/login", { agentId: agent.id }, "suki")}>sign in with pi</button> and refresh models.</p>
      ) : null}
      {!sukiOpen && <CommandCard scope="suki" />}
      {error && <ErrorState message={error} />}
    </div>
  );
}
