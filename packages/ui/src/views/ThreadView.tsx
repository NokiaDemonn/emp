import { ConfirmButton } from "../components/controls";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Thread, TranscriptItem } from "@emp/protocol";
import { ClampedText, EmptyState, ErrorState, Field, HarnessBadge, LoadingState } from "../components/common";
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
  MessageFiles,
  ReplyText,
  ScheduledTag,
  useSlashMenu,
} from "../components/ComposerParts";
import { useTurnMemory } from "../components/SharedMemory";
import { usePromptCoach } from "../components/PromptCoach";
import { useDictation } from "../components/Dictation";
import { IconChevron, IconClock, IconCopy, IconSend, IconStop } from "../components/icons";
import { folderLines, splitAttachments } from "../lib/attach";
import { CommandCard, QuestionCards } from "../components/ChatCards";
import { ElsewhereBar, GoalBar, ScheduleBar } from "../components/SessionBars";
import { newScheduleDraft } from "../lib/schedule";
import { EffortPicker, Picker } from "../components/Picker";
import { TerminalView } from "../components/TerminalView";
import { PhoneSheet, useCompact } from "../components/PhoneSheet";
import { Collapsible, LiveActivity, LONG_TEXT_LIMIT } from "../components/LiveActivity";
import { MarkdownDirectory } from "../components/Markdown";
import { shortPath, stripContext, stripMarkdown } from "../lib/format";
import { earlierRange, laterRange } from "../lib/paging";
import { formatDateTime } from "../lib/time";
import { isCopilotModel } from "../lib/models";
import { useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import { CHAT_HARNESSES, liveFor, projectName } from "../store/workspace";
import { canTerminal } from "./TabBar";

/** Orion-only chats (stored in orion.db) have no harness session to continue. */
function orionOnly(t: Thread): boolean {
  return t.session.profile?.startsWith("orion:") ?? false;
}

function canChat(t: Thread): boolean {
  return !orionOnly(t) && CHAT_HARNESSES.includes(t.harness);
}

export function ThreadView({ pending }: { pending: boolean }) {
  const compact = useCompact();
  const { remoteName } = useHost();
  const toggleDetails = useWorkspace((s) => s.toggleDetails);
  const thread = useWorkspace((s) => s.thread);
  const paneTerminalId = useWorkspace((s) => s.paneTerminalId);
  const details = useWorkspace((s) => s.detailsOpen);
  const chatOwner = useWorkspace((s) => (s.selectedThreadId ? liveFor(s, s.selectedThreadId)?.owner : undefined));
  const data = pending ? null : thread.data;
  const drop = useFileDrop(data?.id ?? "");
  const droppable = !!data && canChat(data) && chatOwner !== "terminal";

  return (
    <section className="emp-detail" data-orion-ui="panel" aria-label="Thread" {...(droppable ? drop.props : {})}>
      <DropHint dropping={droppable && drop.dropping} />
      {!pending && thread.status === "loading" && !data && <LoadingState label="Loading thread…" />}
      {!pending && thread.status === "error" && !data && <ErrorState message={thread.error ?? "Could not load thread"} />}
      {data && details && (compact
        ? <PhoneSheet title="Details" close={toggleDetails}><ThreadDetails thread={data} /></PhoneSheet>
        : <ThreadDetails thread={data} />)}
      <MarkdownDirectory value={data?.cwd ?? null}>
        <Transcript pending={pending} />
      </MarkdownDirectory>
      {!remoteName && data && paneTerminalId && <TerminalPane terminalId={paneTerminalId} />}
      {data && <Composer key={data.id} thread={data} />}
    </section>
  );
}

function ThreadDetails({ thread: t }: { thread: Thread }) {
  const { remoteName } = useHost();
  const project = useWorkspace((s) => projectName(s, t.projectId));
  return (
    <div className="emp-details">
      <dl className="emp-fields">
        <Field label="Harness">
          <HarnessBadge harness={t.harness} />
        </Field>
        <Field label="Model">{t.model ?? "—"}</Field>
        {project && <Field label="Project">{project}</Field>}
        <Field label="Directory">
          <span className="emp-mono emp-break">{t.cwd ?? "—"}</span>
        </Field>
        <Field label="Created">{formatDateTime(t.createdAt)}</Field>
        <Field label="Updated">{formatDateTime(t.updatedAt)}</Field>
        {t.messageCount !== null && <Field label="Messages">{t.messageCount.toLocaleString()}</Field>}
        <Field label="Session">
          <span className="emp-mono emp-break">{t.session.sessionId}</span>
        </Field>
        {t.importedFrom && (
          <Field label="Source">
            <span className="emp-mono emp-break" title={t.importedFrom.path}>
              {shortPath(t.importedFrom.path, 90)}
            </span>
          </Field>
        )}
      </dl>
      {!remoteName && canTerminal(t) && <ResumeBox />}
    </div>
  );
}

function ResumeBox() {
  const resume = useWorkspace((s) => s.resume);
  const host = useHost();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  if (resume.status === "idle" || resume.status === "loading") return null;
  if (resume.status === "error") return <ErrorState message={resume.error ?? "Could not build the resume command"} />;
  if (!resume.spec) return null;

  const display = resume.spec.display;
  const clipboard = host.clipboard;
  return (
    <div className="emp-resume">
      <div className="emp-form__label">Resume in any terminal</div>
      <div className="emp-codebox">
        <code className="emp-mono emp-break">{display}</code>
        {clipboard && (
          <button
            type="button"
            className="emp-button emp-button--icon"
            data-orion-ui="button"
            aria-label={copied ? "Copied" : "Copy command"}
            title={copied ? "Copied" : "Copy"}
            onClick={() => {
              clipboard.write(display).then(
                () => setCopied(true),
                () => host.notify("Copy failed", "The clipboard is not available."),
              );
            }}
          >
            {copied ? "✓" : <IconCopy />}
          </button>
        )}
      </div>
      <div className="emp-note">One process per session: return EMP's chat or terminal first.</div>
    </div>
  );
}

function Transcript({ pending }: { pending: boolean }) {
  const tr = useWorkspace((s) => s.transcript);
  const open = useWorkspace((s) => s.openThread);
  const loadEarlier = useWorkspace((s) => s.loadEarlier);
  const loadLater = useWorkspace((s) => s.loadLater);
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const running = useWorkspace((s) => liveFor(s, s.selectedThreadId)?.status === "running");
  const hasLive = useWorkspace((s) => s.liveView.threadId === s.selectedThreadId && (!!s.liveView.partial || !!s.liveView.tail.length));
  const busy = pending || running || hasLive;
  const { stuck, toBottom, toSource } = useStickToBottom(scrollRef, innerRef, pending ? "starting" : `${tr.threadId}:${busy || tr.items.length ? "visible" : tr.status}`);

  // Source links open on the matching instruction instead of following new content.
  useLayoutEffect(() => {
    if (tr.status !== "ready") return;
    if (tr.instruction !== undefined) toSource();
    else toBottom();
  }, [tr.threadId, tr.status, tr.instruction, toBottom, toSource]);

  // Sending (a turn starts) always brings the newest reply into view.
  useEffect(() => {
    if (running) toBottom();
  }, [running, toBottom]);

  // Keep the viewport steady when earlier items are prepended.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const a = anchor.current;
    if (!el || !a) return;
    anchor.current = null;
    el.scrollTop = a.top + (el.scrollHeight - a.height);
  }, [tr.start]);

  if (!busy && tr.status === "loading") return <LoadingState label="Loading transcript…" />;
  if (!busy && tr.status === "error" && tr.items.length === 0) return <ErrorState message={tr.error ?? "Could not load transcript"} />;
  if (!busy && tr.status === "ready" && tr.total === 0) return <EmptyState title="Empty transcript" hint="This session has no messages EMP can show." />;

  const earlier = !pending && earlierRange(tr);
  const later = !pending && laterRange(tr);

  return (
    <div ref={scrollRef} className="emp-transcript" aria-label="Transcript">
      <div ref={innerRef} className="emp-transcript__inner">
        {earlier && (
          <div className="emp-transcript__pager">
            <button
              type="button"
              className="emp-button"
              data-orion-ui="button"
              disabled={tr.loadingEarlier}
              onClick={() => {
                const el = scrollRef.current;
                if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop };
                void loadEarlier();
              }}
            >
              {tr.loadingEarlier ? "Loading…" : `Load earlier (${tr.start} more)`}
            </button>
          </div>
        )}
        {!pending && tr.items.map((item, i) => tr.start + i === tr.instruction
          ? <div key={tr.start + i} className="emp-memory-source" aria-label="Source of preference">
              <small>Source of preference</small>
              <TranscriptEntry item={item} />
            </div>
          : <TranscriptEntry key={tr.start + i} item={item} />)}
        {later && (
          <div className="emp-transcript__pager">
            <button type="button" className="emp-button" data-orion-ui="button" disabled={tr.loadingLater} onClick={() => void loadLater()}>
              {tr.loadingLater ? "Loading…" : `Load more (${tr.total - tr.start - tr.items.length} more)`}
            </button>
          </div>
        )}
        {!later && <LiveTail pending={pending} />}
        {!pending && tr.error && <ErrorState message={tr.error} />}
      </div>
      {(!stuck || later) && (
        <button type="button" className="emp-jump" onClick={() => later && tr.threadId ? void open(tr.threadId) : toBottom()}>
          <IconChevron open />
          Jump to latest
        </button>
      )}
    </div>
  );
}

/** Distance from the bottom (px) that still counts as "at the bottom". */
const STICK_SLACK = 48;

/**
 * Follow new content while the reader is at the bottom. "At the bottom" is decided by the
 * reader's own scrolling (before content grows), and any growth of the transcript (streamed
 * text, a long tool output, rows that render late) re-pins it while stuck.
 */
function useStickToBottom(scrollRef: RefObject<HTMLDivElement | null>, innerRef: RefObject<HTMLDivElement | null>, mountKey: string) {
  const [stuck, setStuck] = useState(true);
  const stuckRef = useRef(true);
  const programmatic = useRef(false);

  /** Scroll to the end; flags it so the resulting scroll event isn't read as the reader's. */
  const pin = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = el.scrollHeight - el.clientHeight;
    if (Math.abs(el.scrollTop - target) <= 1) return;
    programmatic.current = true;
    el.scrollTop = target;
  }, [scrollRef]);

  const toBottom = useCallback(() => {
    stuckRef.current = true;
    setStuck(true);
    pin();
  }, [pin]);

  useEffect(() => {
    const el = scrollRef.current;
    const inner = innerRef.current;
    if (!el || !inner) return;
    const onScroll = () => {
      if (programmatic.current) {
        programmatic.current = false;
        return;
      }
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_SLACK;
      if (atBottom !== stuckRef.current) {
        stuckRef.current = atBottom;
        setStuck(atBottom);
      }
    };
    const grow = new ResizeObserver(() => {
      if (stuckRef.current) pin();
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    grow.observe(inner);
    grow.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      grow.disconnect();
    };
    // Re-attach when the transcript element itself is replaced (another thread, loading → ready).
  }, [mountKey, scrollRef, innerRef, pin]);

  const toSource = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stuckRef.current = el.scrollHeight <= el.clientHeight;
    setStuck(stuckRef.current);
    programmatic.current = false;
    el.scrollTop = 0;
  }, [scrollRef]);

  return { stuck, toBottom, toSource };
}

/** Items streamed since the transcript was fetched, plus the block being written right now. */
function LiveTail({ pending }: { pending: boolean }) {
  const starting = useWorkspace((s) => pending ? s.starting : null);
  const live = useWorkspace((s) => s.liveView);
  const selected = useWorkspace((s) => s.selectedThreadId);
  const running = useWorkspace((s) => liveFor(s, s.selectedThreadId)?.status === "running");

  // Keep these rows mounted across the permanent id handoff, including expanded activity.
  if (pending ? !starting : live.threadId !== selected) return null;
  const view = starting ?? live;
  const status = starting && view.tail.length === 1 ? `Starting ${starting.agent}…` : starting || running ? "Working" : null;
  return (
    <>
      {view.tail.map((item, i) => (
        <TranscriptEntry key={`live-${i}`} item={item} />
      ))}
      <LiveActivity partial={view.partial} status={status} />
    </>
  );
}

function TerminalPane({ terminalId }: { terminalId: string }) {
  const info = useWorkspace((s) => s.terminals[terminalId]);
  const live = useWorkspace((s) => liveFor(s, s.selectedThreadId));
  const setPane = useWorkspace((s) => s.setPaneTerminal);
  const kill = useWorkspace((s) => s.killTerminal);
  const release = useWorkspace((s) => s.release);
  const isTakeover = live?.owner === "terminal" && live.terminalId === terminalId;

  return (
    <div className="emp-pane" data-orion-ui="panel">
      <div className="emp-pane__bar" data-orion-ui="toolbar">
        <span className="emp-truncate">{info?.title ?? "Terminal"}</span>
        {info?.state === "exited" && (
          <span className="emp-note" data-orion-ui="muted">
            exited{info.exitCode !== null ? ` (${info.exitCode})` : ""}
          </span>
        )}
        <span className="emp-row__spacer" />
        {isTakeover ? (
          <button type="button" className="emp-button emp-button--small" data-orion-ui="button" onClick={() => void release()}>
            Return to chat
          </button>
        ) : (
          <button
            type="button"
            className="emp-button emp-button--small"
            data-orion-ui="button"
            onClick={() => {
              void kill(terminalId);
              setPane(null);
            }}
          >
            {info?.state === "exited" ? "Close" : "Kill"}
          </button>
        )}
        <button type="button" className="emp-button emp-button--small" data-orion-ui="button" title="Hide (keeps running)" onClick={() => setPane(null)}>
          Hide
        </button>
      </div>
      <TerminalView key={terminalId} terminalId={terminalId} />
    </div>
  );
}

/** The chat's model. A pick applies from the next message on and stays: the daemon keeps it. */
function ThreadModelPicker({ thread }: { thread: Thread }) {
  const profile = thread.harness === "hermes" ? (thread.session.profile ?? "") : "";
  const catalogue = useWorkspace((s) => s.models[`${thread.harness}:${profile}`]?.data);
  const loadModels = useWorkspace((s) => s.loadModels);
  const picked = useWorkspace((s) => s.threadModels[thread.id]);
  const setPick = useWorkspace((s) => s.setThreadModel);
  const effort = useWorkspace((s) => s.threadEfforts[thread.id]);
  const setEffort = useWorkspace((s) => s.setThreadEffort);
  // A chat that hasn't been imported yet runs on its agent's model.
  const agentModel = useWorkspace((s) => s.agents.data?.find((a) => a.id === thread.agentId)?.model ?? null);
  useEffect(() => {
    void loadModels(thread.harness, profile || null);
  }, [thread.harness, profile, loadModels]);

  const saved = picked ?? thread.model ?? agentModel;
  const current = saved && !isCopilotModel(saved) ? saved : null;
  const short = current?.replace(/^[\w-]+\//, "") ?? null;
  if (!catalogue?.length) {
    return short ? (
      <span className="emp-composer__model emp-truncate" title={`${thread.harness} · ${current}`}>
        {short}
      </span>
    ) : null;
  }
  const known = catalogue.find((m) => m.id === current);
  return (
    <>
      <Picker
        label={known?.label ?? short ?? "Model"}
        title="Model for this chat, from your next message on"
        value={current}
        onChange={(id) => setPick(thread.id, id)}
        onOpen={() => void loadModels(thread.harness, profile || null, true)}
        options={[
          ...(current && !known ? [{ id: current, label: short!, detail: <span className="emp-mono">current</span> }] : []),
          ...catalogue.map((m) => ({ id: m.id, label: m.label, group: m.group ?? undefined })),
        ]}
      />
      <EffortPicker
        levels={known?.efforts}
        value={effort ?? (current === thread.model ? thread.effort : null)}
        onChange={(level) => setEffort(thread.id, level)}
      />
    </>
  );
}

/** Desktop Enter sends or steers. Phone Return adds a line, with send actions on the toolbar. */
function Composer({ thread }: { thread: Thread }) {
  const compact = useCompact();
  const [sendOptions, setSendOptions] = useState(false);
  const live = useWorkspace((s) => liveFor(s, thread.id));
  const composer = useWorkspace((s) => s.composer);
  const send = useWorkspace((s) => s.send);
  const interrupt = useWorkspace((s) => s.interrupt);
  const takeover = useWorkspace((s) => s.takeover);
  const release = useWorkspace((s) => s.release);
  const runCommand = useWorkspace((s) => s.runCommand);
  const runNative = useWorkspace((s) => s.runNative);
  const setComposerError = useWorkspace((s) => s.setComposerError);
  const openNew = useWorkspace((s) => s.setNewThreadOpen);
  const editSchedule = useWorkspace((s) => s.editSchedule);
  const store = useWorkspaceStore();
  const host = useHost();
  const draft = useDraft(thread.id);
  const { text, setText } = draft;
  const onPaste = usePasteFiles(thread.id);
  const [lastEsc, setLastEsc] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const running = live?.status === "running";
  const held = live && live.queued.length > 0 && !running && live.status !== "needs-input";
  const canType = canChat(thread) && live?.owner !== "terminal";
  const memory = useTurnMemory(thread.id, { projectId: thread.projectId, threadId: thread.id, agentId: thread.agentId }, thread.harness, canType && !host.remoteName);
  const voice = useDictation(thread.id, inputRef, composer.sending || !canType);
  useEffect(() => {
    if (!running || !compact) setSendOptions(false);
  }, [running, compact]);

  const submitText = async (raw: string, mode: "prompt" | "steer" | "follow-up", force = false) => {
    const msg = raw.trim();
    const blocked = memory.noteBlock(msg);
    if (blocked) return setComposerError(blocked);
    const attached = draft.ids.length + draft.folders.length;
    if (voice.active || (!msg && attached === 0) || draft.uploading) return;
    const name = raw.startsWith("/") && attached === 0 ? slashName(msg) : null;
    const commands = name ? await slash.ensure() : [];
    const run = name ? commandRun(msg, commands) : "chat";
    // Codex runs no slash commands of its own in chat, so an unknown one would arrive as text.
    if (name && thread.harness === "codex" && !commands.some((c) => c.name === name)) {
      setComposerError(`Codex has no /${name}. Type / to see its commands, or start with a space to send the text as it is.`);
      return;
    }
    // Commands that need the harness's own UI (`/login`, `/settings`, …) open in a card here.
    if (run === "terminal") {
      if (await runCommand(msg, { threadId: thread.id })) draft.sent();
      return;
    }
    if (run === "native") {
      const name = slashName(msg);
      if (name === "copy") {
        const st = store.getState();
        const items = [...st.transcript.items, ...(st.liveView.threadId === thread.id ? st.liveView.tail : [])];
        const last = items.reverse().find((i) => i.kind === "assistant");
        if (last && last.kind === "assistant") void host.clipboard?.write(last.text);
        draft.sent();
      } else if (name === "new") {
        openNew(true);
        draft.sent();
      } else if (await runNative(thread.id, msg)) draft.sent();
      return;
    }
    // Claude only reads inside the folders it was given, so a dropped folder is given first.
    if (thread.harness === "claude") {
      for (const dir of draft.folders) if (!(await runNative(thread.id, `/add-dir ${dir}`))) return;
    }
    const full = draft.folders.length ? [msg, folderLines(draft.folders)].filter(Boolean).join("\n\n") : msg;
    if (await send(full, mode, force, draft.ids, thread.id, memory.turn(msg))) draft.sent();
  };
  const slash = useSlashMenu(thread.harness, thread.agentId, text, setText, (t) => void submitText(t, running ? "steer" : "prompt"));

  const coach = usePromptCoach(thread.id, draft, inputRef, voice.active || running || !canType || composer.sending,
    thread.model ?? "", () => submitText(text, "prompt"));

  // Grow with the text, up to the CSS max-height.
  useComposerHeight(inputRef, text, canType);

  if (!canChat(thread)) {
    return (
      <div className="emp-composer">
        <div className="emp-composer__notice">
          {orionOnly(thread)
            ? "This chat lives only in Orion Terminal, so there's no session to continue."
            : `Chat with ${thread.harness} threads arrives in a later phase. Open it in the terminal instead.`}
        </div>
      </div>
    );
  }
  if (live?.owner === "terminal") {
    return (
      <div className="emp-composer">
        <CommandCard scope={thread.id} />
        <div className="emp-composer__notice">
          <span>This session is open in the terminal.</span>
          {!host.remoteName && <button type="button" className="emp-link" onClick={() => void release()}>
            Return to chat
          </button>}
        </div>
      </div>
    );
  }

  const submit = (mode: "prompt" | "steer" | "follow-up", force = false) =>
    coach.submit(mode === "prompt" && !force ? undefined : () => submitText(text, mode, force));

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.onKeyDown(e)) return;
    if (e.key === "Escape") {
      const now = Date.now();
      if (running && now - lastEsc < 600) {
        e.preventDefault();
        void interrupt();
        setLastEsc(0);
      } else setLastEsc(now);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (!compact || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) void submit("follow-up");
      else void submit(running ? "steer" : "prompt");
    }
  };

  const busyElsewhere = composer.error?.includes("retry with force");
  return (
    <div className="emp-composer">
      <div className="emp-composer__updates">
        <ElsewhereBar thread={thread} />
        <GoalBar thread={thread} />
        {!host.remoteName && <ScheduleBar thread={thread} />}
        <CommandCard scope={thread.id} />
        <QuestionCards threadId={thread.id} />
        {live?.status === "failed" && live.error && <div className="emp-alert">{live.error}</div>}
        {composer.error && (
          <div className="emp-alert" role="alert">
            <span>{composer.error}</span>
            {busyElsewhere && (
              <span className="emp-alert__actions">
                <button type="button" className="emp-link" onClick={() => void submit("prompt", true)}>
                  Send anyway
                </button>
                {!host.remoteName && <button type="button" className="emp-link" onClick={() => void takeover(true)}>
                  Open in terminal anyway
                </button>}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="emp-composer__card" onKeyDownCapture={voice.onKeyDownCapture} data-running={running || undefined}>
        {live && live.queued.length > 0 && (
          <div className="emp-queue">
            <span className="emp-queue__label">{held ? "Held" : "Queued"}</span>
            {held && <>
              {host.clipboard && <button type="button" className="emp-link"
                onClick={() => void host.clipboard?.write(live.queued.join("\n\n"))}>Copy text</button>}
              <ConfirmButton label="Clear queue" confirm="Clear all?" className="emp-link" onConfirm={() => void interrupt()} />
            </>}
            {live.queued.map((q, i) => (
              <span key={i} className="emp-queue__item emp-truncate" title={q}>
                {q}
              </span>
            ))}
          </div>
        )}
        {voice.status}
        {coach.panel}
        {!voice.active && slash.menu}
        {memory.attachedNotes}
        <DraftFiles draft={thread.id} agentId={thread.agentId} grants={thread.harness === "claude"} />
        <div className="emp-composer__row">
          <textarea
            ref={inputRef}
            className="emp-composer__input"
            data-orion-ui="input"
            rows={1}
            onPaste={onPaste}
            onDrop={memory.markExternal}
            aria-label={`Message ${thread.harness}`}
            title={compact ? undefined : running ? "↵ steer · ⌘↵ queue · esc esc stop" : "↵ send · shift ↵ new line"}
            placeholder={running ? "Steer the running turn…" : "Ask anything, / for commands"}
            value={text}
            readOnly={voice.active}
            disabled={composer.sending}
            onChange={(e) => setText(e.target.value)}
            {...coach.events}
            onKeyDown={onKeyDown}
          />
          <div className="emp-composer__controls">
            <AttachButton draft={thread.id} disabled={composer.sending} />
            {memory.button}
            <div className="emp-composer__choices">
              <ThreadModelPicker thread={thread} />
            </div>
            <div className="emp-composer__actions">
              {!host.remoteName && <button
                type="button"
                className="emp-icon-button"
                aria-label="Schedule a message in this thread"
                disabled={voice.active}
                title="Schedule this message: send it here later, or on a timetable"
                onClick={() => editSchedule(newScheduleDraft(null, { threadId: thread.id, prompt: text.trim(), title: "" }))}
              >
                <IconClock />
              </button>}
              {coach.button}
              {voice.button}
              {compact && running && (text.trim() || draft.files.length > 0) && (
                <button type="button" className="emp-send" aria-label="Send options" disabled={voice.active || draft.uploading || composer.sending} onClick={() => setSendOptions(true)}>
                  <IconSend />
                </button>
              )}
              {running && sendOptions && compact && (
                <PhoneSheet title="Send options" close={() => setSendOptions(false)}>
                  <div className="emp-phone-send">
                    <button type="button" className="emp-button" onClick={() => { setSendOptions(false); void submit("steer"); }}>Steer this turn</button>
                    <button type="button" className="emp-button" onClick={() => { setSendOptions(false); void submit("follow-up"); }}>Queue for the next turn</button>
                  </div>
                </PhoneSheet>
              )}
              {running ? (
                <button type="button" className="emp-send" data-stop aria-label="Stop" title="Stop (esc esc)" onClick={() => void interrupt()}>
                  <IconStop />
                </button>
              ) : (
                <button
                  type="button"
                  className="emp-send"
                  aria-label="Send"
                  title="Send (↵)"
                  disabled={voice.active || (!text.trim() && draft.ids.length + draft.folders.length === 0) || draft.uploading || composer.sending}
                  onClick={() => void submit("prompt")}
                >
                  <IconSend />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One-line preview: whitespace collapsed, so pretty-printed JSON still says something. */
function previewText(text: string, max = 140): string {
  const flat = text.slice(0, max * 4).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

const TranscriptEntry = memo(function TranscriptEntry({ item }: { item: TranscriptItem }) {
  switch (item.kind) {
    case "user": {
      const { text, files } = splitAttachments(stripContext(item.text));
      return (
        <div className="emp-msg" data-kind="user">
          <div className="emp-bubble">
            <ScheduledTag text={item.text} />
            {text && <ClampedText className="emp-msg__text" text={text} limit={LONG_TEXT_LIMIT} />}
            <MessageFiles files={files} />
          </div>
        </div>
      );
    }
    case "assistant":
      return (
        <div className="emp-msg" data-kind="assistant" title={item.model ?? undefined}>
          <ReplyText text={item.text} limit={LONG_TEXT_LIMIT} />
        </div>
      );
    case "thinking":
      return <Collapsible kind="thinking" label="Thought" preview={previewText(stripMarkdown(item.text))} body={item.text} markdown />;
    case "toolCall":
      return <Collapsible kind="toolCall" label={item.name} preview={previewText(item.input)} body={item.input} mono />;
    case "toolResult":
      return (
        <Collapsible
          kind="toolResult"
          label={item.isError ? "Error" : "Output"}
          preview={previewText(item.output)}
          body={item.output}
          mono
          error={item.isError}
        />
      );
    case "system":
      return (
        <div className="emp-msg" data-kind="system">
          <span>{item.text}</span>
        </div>
      );
  }
});
