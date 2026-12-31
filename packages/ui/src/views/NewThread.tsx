import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CommandCard } from "../components/ChatCards";
import { ErrorState, HarnessBadge } from "../components/common";
import {
  AttachButton,
  useComposerHeight,
  DraftFiles,
  DropHint,
  commandRun,
  slashName,
  useDraft,
  useFileDrop,
  usePasteFiles,
  useSlashMenu,
} from "../components/ComposerParts";
import { useTurnMemory } from "../components/SharedMemory";
import { usePromptCoach } from "../components/PromptCoach";
import { useDictation } from "../components/Dictation";
import { IconClock, IconFolder, IconPlus, IconSend, IconSources, IconSuki } from "../components/icons";
import { EffortPicker, Picker } from "../components/Picker";
import { useCompact } from "../components/PhoneSheet";
import { folderLines } from "../lib/attach";
import { newScheduleDraft } from "../lib/schedule";
import { shortPath } from "../lib/format";
import { isCopilotModel } from "../lib/models";
import { useHost, useWorkspace } from "../store/context";
import { NEW_DRAFT, agentDraft, isThreadAgent, newThreadAgent, newThreadProject } from "../store/workspace";

/** The New thread tab, Hermes-style: a wordmark and one composer that picks the agent and folder. */
export function NewThread() {
  const compact = useCompact();
  const { remoteName } = useHost();
  const agents = useWorkspace((s) => s.agents);
  const pickedProject = useWorkspace(newThreadProject);
  const state = useWorkspace((s) => s.newThread);
  const start = useWorkspace((s) => s.startThread);
  const agent = useWorkspace(newThreadAgent);
  const agentId = agent?.id ?? null;
  const defaultAgentId = useWorkspace((s) => s.settings.defaultAgentId);
  const updateSettings = useWorkspace((s) => s.updateSettings);
  const setAgentId = useWorkspace((s) => s.setNewThreadAgent);
  const loadAgents = useWorkspace((s) => s.loadAgents);
  const model = useWorkspace((s) => s.newThreadModel);
  const setModel = useWorkspace((s) => s.setNewThreadModel);
  const effort = useWorkspace((s) => s.newThreadEffort);
  const setEffort = useWorkspace((s) => s.setNewThreadEffort);
  const loadModels = useWorkspace((s) => s.loadModels);
  const models = useWorkspace((s) => s.models);
  const projects = useWorkspace((s) => s.projects.data);
  const setProjectId = useWorkspace((s) => s.setNewThreadProject);
  const showSection = useWorkspace((s) => s.showSection);
  const openSuki = useWorkspace((s) => s.setSukiOpen);
  const editAgent = useWorkspace((s) => s.editAgent);
  const usable = useMemo(() => (agents.data ?? []).filter(isThreadAgent), [agents.data]);
  const cwd = useWorkspace((s) => s.newThreadCwd);
  const setCwd = useWorkspace((s) => s.setNewThreadCwd);
  const [editingDir, setEditingDir] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const runCommand = useWorkspace((s) => s.runCommand);
  const setNewThreadError = useWorkspace((s) => s.setNewThreadError);
  const signingIn = useWorkspace((s) => !!s.commandCards.new);
  const draft = useDraft(DRAFT);
  const choice = useWorkspace((s) => s.memoryChoices[DRAFT]);
  const chooseMemory = useWorkspace((s) => s.chooseMemory);
  const { text, setText } = draft;
  const drop = useFileDrop(DRAFT, "workdir");
  const onPaste = usePasteFiles(DRAFT);

  useEffect(() => {
    if (agents.status === "idle") void loadAgents();
  }, [agents.status, loadAgents]);

  useEffect(() => { if (!compact) inputRef.current?.focus(); }, [agentId, compact]);

  const voice = useDictation(DRAFT, inputRef, state.sending);
  useComposerHeight(inputRef, text);

  const modelsKey = agent ? `${agent.harness}:${agent.harness === "hermes" ? (agent.harnessProfile ?? "") : ""}` : "";
  const modelState = models[modelsKey];
  const catalogue = modelState?.data ?? [];

  useEffect(() => {
    if (agent) void loadModels(agent.harness, agent.harness === "hermes" ? agent.harnessProfile : null);
  }, [agent, loadModels]);

  // pi lists only providers it's signed in to, so a default model from a missing provider
  // means the agent can't start until the owner logs in.
  const provider = agent?.harness === "pi" ? agent.model?.split("/")[0] : undefined;
  const signInNeeded =
    !model && !!provider && modelState?.status === "ready" && !catalogue.some((m) => m.id === agent?.model || m.group === provider);

  // Picked project (composer) > sidebar project filter > the agent's own folder.
  // A dropped working folder beats them all (it's the project if one lives there).
  const dir = draft.workdir ?? cwd ?? pickedProject?.rootPath ?? agent?.cwd ?? null;
  const droppedProject = draft.workdir ? (projects?.find((p) => p.rootPath === draft.workdir) ?? null) : null;
  const projectFor = draft.workdir ? (droppedProject?.id ?? null) : cwd ? null : (pickedProject?.id ?? null);
  const memory = useTurnMemory(DRAFT, { projectId: projectFor, threadId: null, agentId }, agent?.name ?? "agent", !!agent && !remoteName);
  const editSchedule = useWorkspace((s) => s.editSchedule);
  const setDraftFolder = useWorkspace((s) => s.setDraftFolder);
  /** Picking a folder another way makes a dropped working folder context. */
  const dropWorkdir = () => {
    const chip = draft.files.find((f) => f.folder?.use === "workdir");
    if (chip) setDraftFolder(DRAFT, chip.key, { use: "context" });
  };
  const defaultModel = agent?.model ?? (agent?.harness === "hermes" ? "profile model" : "harness default");
  const defaultAllowed = !isCopilotModel(defaultModel);
  const efforts = catalogue.find((m) => m.id === (model ?? agent?.model))?.efforts;

  const submitText = async (raw: string) => {
    const msg = raw.trim();
    const blocked = memory.noteBlock(msg);
    if (blocked) return setNewThreadError(blocked);
    const attached = draft.ids.length + draft.folders.length;
    if (voice.active || !agent || (!msg && attached === 0) || draft.uploading || state.sending) return;
    const run = slashName(msg) && attached === 0 ? commandRun(msg, await slash.ensure()) : "chat";
    // Commands that need the harness's own UI (`/login`, `/settings`, …) open in a card below.
    if (run === "terminal") {
      if (await runCommand(msg, { agentId: agent.id })) draft.sent();
      return;
    }
    // Before a thread exists only `/model <id>` means something (it picks the model), and
    // Codex's `/goal <objective>`, which starts the thread on that goal.
    const goalStart = run === "native" && agent.harness === "codex" && /^\/goal\s+\S/.test(msg) && !/^\/goal\s+(pause|resume|clear)\s*$/.test(msg);
    if (run === "native" && !goalStart) {
      const [name, ...rest] = msg.slice(1).split(/\s+/);
      if (name === "model" && rest.length > 0) {
        setModel(rest.join(" "));
        draft.sent();
      } else if (name === "new") {
        draft.sent();
        setAgentId(null);
      } else setNewThreadError(`/${name} works inside a thread; start one first.`);
      return;
    }
    const full = draft.folders.length ? [msg, folderLines(draft.folders)].filter(Boolean).join("\n\n") : msg;
    const ok = await start(agent.id, full, dir, {
      model,
      effort,
      projectId: projectFor,
      attachments: draft.ids,
      memory: memory.turn(msg),
    });
    if (ok) {
      draft.sent();
      setCwd(null);
    }
  };
  const slash = useSlashMenu(agent?.harness ?? null, agent?.id ?? null, text, setText, (t) => void submitText(t));
  const coach = usePromptCoach(DRAFT, draft, inputRef, voice.active || !agent || state.sending,
    JSON.stringify([agentId, model, dir]), () => submitText(text));
  const submit = () => coach.submit();
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.onKeyDown(e)) return;
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (!compact || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  };

  const agentPicker = (
    <Picker
      label={agent ? agent.name : agents.status === "loading" ? "Loading…" : "Pick an agent"}
      title="Agent"
      value={agentId}
      onChange={setAgentId}
      defaultChoice={{ value: defaultAgentId, onChange: (id) => updateSettings({ defaultAgentId: id }) }}
      options={usable.map((a) => ({
        id: a.id,
        label: a.name,
        detail: (
          <>
            <HarnessBadge harness={a.harness} /> <span className="emp-mono emp-truncate">{a.model ?? "default"}</span>
          </>
        ),
      }))}
    />
  );
  const folderButton = (
    <button
      type="button"
      className="emp-icon-button emp-composer__plus"
      aria-label="Choose folder"
      aria-expanded={editingDir}
      title={dir ? `Folder: ${dir}` : "Choose folder"}
      onClick={() => setEditingDir((v) => !v)}
    >
      {compact ? <IconFolder /> : <IconPlus />}
    </button>
  );

  const noAgents = agents.status === "ready" && usable.length === 0;
  return (
    <section className="emp-detail emp-new" aria-label="New thread" {...drop.props}>
      <DropHint dropping={drop.dropping} />
      <div className="emp-new__hero">
        <h1 className="emp-wordmark" aria-label="EMP">
          EMP
        </h1>
        <p className="emp-new__tagline">
          {remoteName
            ? `Choose a chat from ${remoteName}. If any are missing, import them in EMP on the PC.`
            : noAgents ? "Import your chats or create an agent to start your first thread." : agent?.role || "Choose an agent and send a message to start a thread."}
        </p>
        <div className="emp-new__actions">
          <button type="button" className="emp-button" onClick={() => openSuki(true)}><IconSuki />Ask Suki</button>
          {!remoteName && <button type="button" className="emp-button" onClick={() => showSection("import")}><IconSources />Import chats</button>}
          {!remoteName && noAgents && <button type="button" className="emp-button" onClick={() => { showSection("agents"); editAgent(agentDraft()); }}><IconPlus />New agent</button>}
        </div>
      </div>

      <div className="emp-composer" hidden={noAgents && !text && !draft.files.length}>
        {agents.status === "error" && <ErrorState message={agents.error ?? "Couldn’t load agents."} onRetry={() => void loadAgents()} />}
        {state.error && <ErrorState message={state.error} />}
        <div className="emp-composer__card" onKeyDownCapture={voice.onKeyDownCapture}>
          {choice?.handoff && <div className="emp-handoff-origin">
            <span className="emp-truncate">{choice.handoff.review ? "Review" : "Continuing"} · {choice.originTitle}</span>
            <button className="emp-link" type="button" onClick={() => chooseMemory(DRAFT, { handoff: undefined, originTitle: undefined })}>
              Remove link
            </button>
          </div>}
          {voice.status}
          {coach.panel}
          {!voice.active && slash.menu}
          {memory.attachedNotes}
          <DraftFiles draft={DRAFT} />
          <div className="emp-composer__row">
            <textarea
              ref={inputRef}
              className="emp-composer__input"
              data-orion-ui="input"
              rows={1}
              aria-label="First message"
              placeholder={state.sending ? "Starting…" : compact ? "What are we building?" : "What are we building? / for commands"}
              value={text}
              readOnly={voice.active}
              disabled={state.sending}
              onPaste={onPaste}
              onDrop={memory.markExternal}
              onChange={(e) => setText(e.target.value)}
              {...coach.events}
              onKeyDown={onKeyDown}
            />
            <div className="emp-composer__controls">
              {!compact && folderButton}
              <AttachButton draft={DRAFT} disabled={state.sending} />
              {memory.button}
              <div className="emp-composer__choices">
                {!compact && agentPicker}
                {agent && (
                  <Picker
                    key={modelsKey}
                    label={catalogue.find((m) => m.id === (model ?? defaultModel))?.label ?? (model || (defaultAllowed ? shortModel(defaultModel) : "Pick a model"))}
                    title="Model"
                    value={model ?? ""}
                    onChange={(id) => setModel(id || null)}
                    onOpen={() => void loadModels(agent.harness, agent.harness === "hermes" ? agent.harnessProfile : null, true)}
                    options={[
                      ...(defaultAllowed ? [{ id: "", label: "Agent default", detail: <span className="emp-mono">{defaultModel}</span> }] : []),
                      ...catalogue.map((m) => ({ id: m.id, label: m.label, group: m.group ?? undefined })),
                      ...(!modelState || modelState.status === "loading"
                        ? [{ id: "__loading", label: "Loading models…", disabled: true }]
                        : modelState.status === "error"
                          ? [{ id: "__error", label: "Couldn't load models · reopen to retry", detail: modelState.error, disabled: true }]
                          : catalogue.length === 0
                            ? [{ id: "__empty", label: "No additional models available", disabled: true }]
                            : []),
                    ]}
                  />
                )}
                <EffortPicker levels={efforts} value={effort ?? (model ? null : agent?.effort)} onChange={setEffort} />
              </div>
              <div className="emp-composer__actions">
                {!remoteName && <button
                  type="button"
                  className="emp-icon-button"
                  aria-label="Schedule it instead"
                  title="Schedule it instead: run later, or on a timetable"
                  disabled={!agent || voice.active}
                  onClick={() =>
                    agent &&
                    editSchedule(
                      newScheduleDraft(agent.id, {
                        prompt: text.trim(),
                        ...(draft.workdir || cwd ? { cwd: (draft.workdir ?? cwd)! } : {}),
                        ...(projectFor ? { projectId: projectFor } : {}),
                      }),
                    )
                  }
                >
                  <IconClock />
                </button>}
                {coach.button}
                {voice.button}
                <button
                  type="button"
                  className="emp-send"
                  aria-label="Start thread"
                  title="Start thread"
                  disabled={voice.active || !agent || (!text.trim() && draft.ids.length + draft.folders.length === 0) || draft.uploading || state.sending}
                  onClick={submit}
                >
                  <IconSend />
                </button>
              </div>
            </div>
          </div>
          {editingDir && (
            <div className="emp-composer__extra">
              <span className="emp-composer__extra-label">Folder</span>
              <input
                className="emp-composer__dir emp-mono"
                aria-label="Folder"
                placeholder={shortPath(pickedProject?.rootPath ?? agent?.cwd ?? "~", 64)}
                autoFocus={compact}
                value={cwd ?? ""}
                onChange={(e) => {
                  dropWorkdir();
                  setCwd(e.target.value || null);
                }}
                onKeyDown={(e) => e.key === "Enter" && inputRef.current?.focus()}
              />
            </div>
          )}
        </div>
        <CommandCard scope="new" />
        {signInNeeded && !model && !signingIn && (
          <div className="emp-composer__note" role="note">
            pi isn't signed in to <span className="emp-mono">{provider}</span>, so {agent?.name} can't use{" "}
            <span className="emp-mono">{agent?.model}</span> yet.{" "}
            <button type="button" className="emp-link" onClick={() => agent && void runCommand("/login", { agentId: agent.id })}>
              Sign in
            </button>{" "}
            (pi's <span className="emp-mono">/login</span>, right here), or pick another model.
          </div>
        )}
        <div className="emp-composer__meta">
          {compact && agentPicker}
          <Picker
            label={
              draft.workdir
                ? (droppedProject?.name ?? (draft.workdir.split("/").pop() || draft.workdir))
                : cwd
                  ? "Custom folder"
                  : (pickedProject?.name ?? "No project")
            }
            title="Project"
            value={draft.workdir ? (droppedProject?.id ?? null) : cwd ? null : (pickedProject?.id ?? "")}
            onChange={(id) => {
              if (id === "__new") {
                showSection("projects");
                return;
              }
              dropWorkdir();
              setCwd(null);
              setProjectId(id || null);
            }}
            options={[
              { id: "", label: "No project", detail: <span className="emp-mono">{shortPath(agent?.cwd ?? "~", 40)}</span> },
              ...(projects ?? []).map((p) => ({ id: p.id, label: p.name, detail: <span className="emp-mono">{shortPath(p.rootPath, 40)}</span> })),
              { id: "__new", label: "New project…" },
            ]}
          />
          {compact ? folderButton : <span className="emp-mono" title={dir ?? undefined}>
            {dir ? shortPath(dir, 60) : "~"}
          </span>}
          {!compact && agent?.effort && !efforts?.length && !model && <span>{agent.effort}</span>}
        </div>
      </div>
    </section>
  );
}

/** Draft key for the New thread composer's attached files. */
const DRAFT = NEW_DRAFT;

/** `openai/gpt-6.1-sol` → `gpt-6.1-sol`; keeps the picker label short. */
function shortModel(m: string): string {
  return m.replace(/^[\w-]+[/:]/, "");
}
