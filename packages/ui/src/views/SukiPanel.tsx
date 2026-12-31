// Suki, EMP's coordinator (Amp's Puck): a chat that opens over whatever page is showing and
// knows what that page is. It starts, finds and steers the owner's agents through the daemon's
// `emp` tools; their calls show here as short activity lines instead of raw JSON.

import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useStore } from "zustand";
import type { TranscriptItem } from "@emp/protocol";
import { SukiAssignments } from "../components/Assignments";
import { CommandCard, QuestionCards } from "../components/ChatCards";
import {
  AttachButton,
  useComposerHeight,
  DraftFiles,
  DropHint,
  MessageFiles,
  ReplyText,
  ScheduledTag,
  useDraft,
  useFileDrop,
  usePasteFiles,
} from "../components/ComposerParts";
import { usePromptCoach } from "../components/PromptCoach";
import { useDictation } from "../components/Dictation";
import { LiveActivity } from "../components/LiveActivity";
import { MarkdownDirectory } from "../components/Markdown";
import { EffortPicker, Picker, type PickerOption } from "../components/Picker";
import { isCopilotModel } from "../lib/models";
import {
  IconClose,
  IconExpand,
  IconNotes,
  IconPlus,
  IconSend,
  IconSettings,
  IconStop,
  IconSuki,
} from "../components/icons";
import { folderLines, splitAttachments } from "../lib/attach";
import { threadTitle } from "../store/threadTitles";
import { cleanTitle, stripContext } from "../lib/format";
import { formatShort } from "../lib/time";
import { useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import { noteFromReply, sameText } from "../store/noteWriter";
import { useCompact } from "../components/PhoneSheet";
import { coordinatorAgent, liveFor, SUKI_DRAFT } from "../store/workspace";

const INACTIVE_MS = 72 * 3_600_000;
const NEW_CHAT = "__new";

const SUGGESTIONS = [
  "What's running right now?",
  "Find the thread where I last worked on the login page",
  "Which dev servers can I stop?",
];

/** On phones a selected thread replaces the full-screen conversation. */
function useOpenThreadFromSuki() {
  const compact = useCompact();
  const close = useWorkspace((s) => s.setSukiOpen);
  const openThread = useWorkspace((s) => s.openThread);
  return (id: string) => {
    if (compact) close(false);
    return openThread(id);
  };
}

export function SukiPanel() {
  const suki = useWorkspace((s) => s.suki);
  const edits = useWorkspace((s) => s.titleEdits);
  const chats = useWorkspace((s) => s.sukiChats);
  const setOpen = useWorkspace((s) => s.setSukiOpen);
  const setup = useWorkspace((s) => s.setWelcome);
  const select = useWorkspace((s) => s.selectSukiChat);
  const openThread = useOpenThreadFromSuki();
  const now = useWorkspace((s) => s.now);
  const drop = useFileDrop(suki.threadId ?? SUKI_DRAFT);
  const current = chats.data?.find((t) => t.id === suki.threadId) ?? null;

  const options = useMemo<PickerOption[]>(() => {
    const list = chats.data ?? [];
    return [
      { id: NEW_CHAT, label: "New conversation" },
      ...list.map((t) => ({
        id: t.id,
        label: threadTitle(t, edits),
        detail: formatShort(t.updatedAt, now),
        group:
          now - t.updatedAt > INACTIVE_MS
            ? "Inactive last 72h"
            : "Conversations",
      })),
    ];
  }, [chats.data, now, edits]);

  return (
    <aside
      className="emp-suki"
      aria-label="Suki"
      {...drop.props}
      onKeyDown={(e) =>
        e.key === "Escape" && !e.defaultPrevented && setOpen(false)
      }
    >
      <DropHint dropping={drop.dropping} />
      <header className="emp-suki__head">
        <span className="emp-suki__mark" aria-hidden="true">
          <IconSuki />
        </span>
        <div className="emp-suki__title">
          <Picker
            label={
              suki.threadId
                ? (current ? threadTitle(current, edits) : "Conversation")
                : "Suki"
            }
            title="Conversations"
            value={suki.threadId ?? NEW_CHAT}
            options={options}
            onChange={(id) => select(id === NEW_CHAT ? null : id)}
          />
        </div>
        <SukiAssignments />
        <button type="button" className="emp-icon-button" title="Set up Suki" aria-label="Set up Suki" onClick={() => setup(true)}>
          <IconSettings />
        </button>
        <button
          type="button"
          className="emp-icon-button"
          title="New conversation"
          aria-label="New conversation"
          onClick={() => select(null)}
        >
          <IconPlus />
        </button>
        {suki.threadId && (
          <button
            type="button"
            className="emp-icon-button"
            title="Open as a tab"
            aria-label="Open as a tab"
            onClick={() => void openThread(suki.threadId!)}
          >
            <IconExpand />
          </button>
        )}
        <button
          type="button"
          className="emp-icon-button"
          title="Close (⌘/)"
          aria-label="Close Suki"
          onClick={() => setOpen(false)}
        >
          <IconClose />
        </button>
      </header>
      <MarkdownDirectory value={current?.cwd ?? null}>
        <SukiTranscript />
      </MarkdownDirectory>
      <SukiComposer />
    </aside>
  );
}

function SukiTranscript() {
  const suki = useWorkspace((s) => s.suki);
  const running = useWorkspace(
    (s) => liveFor(s, s.suki.threadId)?.status === "running",
  );
  const send = useWorkspace((s) => s.sendToSuki);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { tail, partial } = suki.pending ?? suki;
  const rows = useMemo(
    () => pairTools([...suki.items, ...tail]),
    [suki.items, tail],
  );
  const working = running || (suki.sending && !!suki.pending);

  // A keyboard resize should keep the last reply visible unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let following = true;
    const scroll = () => { following = el.scrollHeight - el.scrollTop - el.clientHeight <= 2; };
    const observer = new ResizeObserver(() => { if (following) el.scrollTop = el.scrollHeight; });
    el.addEventListener("scroll", scroll, { passive: true });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", scroll);
    };
  }, []);

  // Follow the conversation (it's short-lived and read from the bottom).
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows.length, partial?.text, suki.pending, working]);

  const empty = !suki.threadId && !suki.pending;
  let last = rows.length - 1;
  while (last >= 0) {
    const row = rows[last];
    if (row?.kind !== "item" || row.item.kind !== "system") break;
    last--;
  }
  const tailRow = rows[last];
  const reply = !working && !suki.sending && !partial && tailRow?.kind === "item" && tailRow.item.kind === "assistant" ? tailRow.item.text : "";
  return (
    <div ref={scrollRef} className="emp-suki__body" aria-live="polite">
      {empty && (
        <div className="emp-suki__intro">
          <span className="emp-suki__face" aria-hidden="true">
            <IconSuki />
          </span>
          <p>
            Ask me to start an agent, find a thread, check on what's running, or
            tidy up.
          </p>
          <div className="emp-suki__suggestions">
            {SUGGESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="emp-suki__suggestion"
                onClick={() => void send(q)}
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      )}
      {suki.status === "loading" && (
        <div className="emp-suki__note">Loading…</div>
      )}
      {rows.map((r, i) => (
        <SukiRow key={i} row={r} />
      ))}
      {reply.trim() && suki.threadId && <SukiNoteActions key={suki.threadId} threadId={suki.threadId} text={reply} />}
      <LiveActivity suki partial={partial} status={working ? (suki.pending ? "Starting Suki…" : "Working") : null} />
    </div>
  );
}

/** Only a deliberate owner click can turn a completed reply into a note.
 * Existing notes always go through the same review and version checks as dictation. */
function SukiNoteActions({ text, threadId }: { text: string; threadId: string }) {
  const store = useWorkspaceStore();
  const host = useHost();
  const book = useWorkspace((s) => s.notebook);
  const inNotes = useWorkspace((s) => s.activeTab === "page:notes");
  const { note, busy, saveError } = useStore(book.state);
  const [error, fail] = useState("");
  const [saving, setSaving] = useState(false);
  if (host.remoteName) return null;

  async function save(existing: boolean) {
    if (saving || busy) return;
    setSaving(true);
    fail("");
    try {
      await book.restore();
      const before = book.state.getState();
      if (before.busy || before.saveError || !await book.flush()) {
        fail("Finish saving your open note first.");
        return;
      }
      const reply = noteFromReply(text);
      if (existing && note) {
        const current = book.state.getState().note;
        if (!current || current.id !== note.id || !sameText(note, current) ||
          !book.writer(current.id).reviewReply(current, reply, threadId)) {
          fail("Check the open note and finish its current draft first.");
          return;
        }
      } else {
        await book.create(null, reply);
        const latest = book.state.getState();
        if (latest.error || latest.saveError || !latest.note || latest.note.id === before.note?.id) {
          fail(latest.error || latest.saveError || "Couldn’t save this note. Try again.");
          return;
        }
      }
      store.getState().setSukiOpen(false);
      store.getState().showSection("notes");
    } finally { setSaving(false); }
  }

  return <div className="emp-suki-note-actions">
    <button type="button" className="emp-button emp-button--ghost" title="Save this reply as a new private note"
      disabled={busy || saving} onClick={() => void save(false)}><IconNotes />Save as note</button>
    {inNotes && note && <button type="button" className="emp-button emp-button--ghost"
      title="Compare this reply with the open note" disabled={busy || saving || !!saveError}
      onClick={() => void save(true)}>Review in note</button>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

type Row =
  | { kind: "item"; item: TranscriptItem }
  | {
      kind: "tool";
      name: string;
      input: string;
      output: string | null;
      isError: boolean;
    };

/** Tool calls joined with their results; thinking and setup noise left out. */
function pairTools(items: TranscriptItem[]): Row[] {
  const rows: Row[] = [];
  const open = new Map<string, Extract<Row, { kind: "tool" }>>();
  let last: Extract<Row, { kind: "tool" }> | null = null;
  for (const item of items) {
    if (item.kind === "toolCall") {
      const row = {
        kind: "tool" as const,
        name: item.name,
        input: item.input,
        output: null,
        isError: false,
      };
      rows.push(row);
      if (item.callId) open.set(item.callId, row);
      last = row;
    } else if (item.kind === "toolResult") {
      const row = (item.callId && open.get(item.callId)) || last;
      if (row && row.output === null) {
        row.output = item.output;
        row.isError = item.isError;
      }
    } else if (item.kind === "thinking") {
      continue;
    } else if (
      item.kind === "system" &&
      /^(Model changed|Thinking level|\[)/.test(item.text)
    ) {
      continue;
    } else {
      rows.push({ kind: "item", item });
    }
  }
  return rows;
}

const SukiRow = memo(function SukiRow({ row }: { row: Row }) {
  if (row.kind === "tool")
    return (
      <ToolRow
        name={row.name}
        input={row.input}
        output={row.output}
        isError={row.isError}
      />
    );
  const item = row.item;
  switch (item.kind) {
    case "user":
      return <UserBubble text={stripContext(item.text)} raw={item.text} />;
    case "assistant":
      return (
        <div className="emp-suki__msg emp-msg" data-kind="assistant">
          <ReplyText text={item.text} />
        </div>
      );
    case "system":
      return <div className="emp-suki__note">{item.text}</div>;
    default:
      return null;
  }
});

function parse(
  json: string | null,
): Record<string, unknown> | unknown[] | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** "Started Reviewer", "Waited for 2 threads", … with the threads involved as links. */
function ToolRow({
  name,
  input,
  output,
  isError,
}: {
  name: string;
  input: string;
  output: string | null;
  isError: boolean;
}) {
  const openThread = useOpenThreadFromSuki();
  const edits = useWorkspace((s) => s.titleEdits);
  const tool = name.replace(/^mcp__emp__/, "");
  const args = (parse(input) ?? {}) as Record<string, unknown>;
  const result = parse(output);
  const done = output !== null;
  const links: { id: string; title: string; status?: string }[] = [];
  let label: string;
  switch (tool) {
    case "list_agents":
      label = "Looked up agents";
      break;
    case "list_projects":
      label = "Looked up projects";
      break;
    case "list_threads":
      label = args.query
        ? `Searched threads for "${str(args.query)}"`
        : args.active_only
          ? "Checked what's running"
          : "Looked through threads";
      break;
    case "read_thread":
      label = "Read a thread";
      break;
    case "start_thread":
      label = done
        ? `Started ${str(args.agent)}`
        : `Starting ${str(args.agent)}…`;
      if (result && !Array.isArray(result) && str(result.thread_id))
        links.push({ id: str(result.thread_id), title: str(result.title) });
      break;
    case "send_message":
      label = args.mode === "steer" ? "Steered a thread" : "Sent instructions";
      break;
    case "interrupt_thread":
      label = "Stopped a turn";
      break;
    case "wait_for_threads": {
      const n = Array.isArray(args.thread_ids) ? args.thread_ids.length : 0;
      label = done
        ? `Waited for ${n} thread${n === 1 ? "" : "s"}`
        : `Waiting for ${n} thread${n === 1 ? "" : "s"}…`;
      if (Array.isArray(result))
        for (const r of result as Record<string, unknown>[])
          links.push({
            id: str(r.thread_id),
            title: str(r.title),
            status: str(r.status),
          });
      break;
    }
    case "open_thread":
      label = "Opened a thread";
      break;
    case "list_dev_servers":
      label = "Checked dev servers";
      break;
    case "stop_dev_server":
      label = "Stopped a dev server";
      break;
    case "schedule_task": {
      const made = result && !Array.isArray(result) ? result : null;
      label = made
        ? `Scheduled "${str(made.title)}" · ${str(made.when)}`
        : done
          ? "Tried to schedule a task"
          : "Scheduling…";
      break;
    }
    case "update_schedule":
      label = args.paused === true ? "Paused a schedule" : args.paused === false ? "Resumed a schedule" : "Changed a schedule";
      break;
    case "list_schedules":
      label = "Checked the schedules";
      break;
    case "delete_schedule":
      label = "Deleted a schedule";
      break;
    case "run_schedule_now":
      label = "Ran a schedule now";
      break;
    default:
      label = tool;
  }
  return (
    <div
      className="emp-suki__tool"
      data-error={isError || undefined}
      data-done={done || undefined}
    >
      <span className="emp-suki__tool-dot" aria-hidden="true" />
      <span className="emp-suki__tool-label">
        {label}
        {isError && output && (
          <span className="emp-suki__tool-error">
            {" "}
            · {output.slice(0, 160)}
          </span>
        )}
      </span>
      {links.map(
        (l) =>
          l.id && (
            <button
              key={l.id}
              type="button"
              className="emp-suki__thread"
              title="Open this thread"
              onClick={() => void openThread(l.id)}
            >
              <span className="emp-truncate">
                {edits.get(l.id) ?? cleanTitle(l.title)}
              </span>
              {l.status && (
                <span className="emp-suki__thread-status">{l.status}</span>
              )}
            </button>
          ),
      )}
    </div>
  );
}

/** The owner's message, with what it carried (`[Attached: …]` lines) as chips. */
function UserBubble({ text: shown, raw }: { text: string; raw: string }) {
  const { text, files } = splitAttachments(shown);
  return (
    <div className="emp-suki__msg" data-kind="user">
      <div className="emp-bubble">
        <ScheduledTag text={raw} />
        {text}
        <MessageFiles files={files} />
      </div>
    </div>
  );
}

function SukiComposer() {
  const compact = useCompact();
  const suki = useWorkspace((s) => s.suki);
  const agent = useWorkspace(coordinatorAgent);
  const running = useWorkspace(
    (s) => liveFor(s, s.suki.threadId)?.status === "running",
  );
  const send = useWorkspace((s) => s.sendToSuki);
  const interrupt = useWorkspace((s) => s.interruptSuki);
  const setModel = useWorkspace((s) => s.setSukiModel);
  const setEffort = useWorkspace((s) => s.setSukiEffort);
  const loadModels = useWorkspace((s) => s.loadModels);
  const models = useWorkspace((s) =>
    agent ? s.models[`${agent.harness}:`] : undefined,
  );
  // The open chat's model, as the daemon has it (it keeps a switch).
  const chat = useWorkspace(
    (s) => s.sukiChats.data?.find((t) => t.id === s.suki.threadId),
  );
  const runCommand = useWorkspace((s) => s.runCommand);
  const signingIn = useWorkspace((s) => !!s.commandCards.suki);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draftKey = suki.threadId ?? SUKI_DRAFT;
  const draft = useDraft(draftKey);
  const { text, setText } = draft;
  const onPaste = usePasteFiles(draftKey);
  const attached = draft.ids.length + draft.folders.length;

  useEffect(() => { if (!compact) inputRef.current?.focus(); }, [suki.threadId, compact]);
  useEffect(() => {
    if (agent && agent.harness !== "hermes")
      void loadModels(agent.harness, null);
  }, [agent, loadModels]);
  const voice = useDictation(draftKey, inputRef, suki.sending || !!suki.pending, true);
  useComposerHeight(inputRef, text);

  const catalogue = models?.data ?? [];
  const chatModel = chat?.model ?? null;
  const shownModel = suki.model ?? chatModel;
  const defaultModel = chatModel ?? agent?.model;
  const efforts = catalogue.find((m) => m.id === (shownModel ?? defaultModel))?.efforts;
  const defaultAllowed = !defaultModel || !isCopilotModel(defaultModel);
  const provider =
    agent?.harness === "pi" ? agent.model?.split("/")[0] : undefined;
  const signInNeeded =
    !suki.threadId &&
    !suki.model &&
    !!provider &&
    models?.status === "ready" &&
    !catalogue.some((m) => m.id === agent?.model || m.group === provider);
  const submitText = async () => {
    const body = text;
    if (voice.active || (!body.trim() && attached === 0) || draft.uploading) return;
    const full = draft.folders.length
      ? [body.trim(), folderLines(draft.folders)].filter(Boolean).join("\n\n")
      : body;
    if (await send(full, draft.ids)) draft.sent();
  };
  const coach = usePromptCoach(draftKey, draft, inputRef, voice.active || running || suki.sending || !!suki.pending,
    shownModel ?? "", submitText, true);
  const submit = () => coach.submit();
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (!compact || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="emp-suki__foot">
      <CommandCard scope="suki" />
      {suki.threadId && <QuestionCards threadId={suki.threadId} />}
      {suki.error && (
        <div className="emp-suki__error" role="alert">
          {suki.error}
        </div>
      )}
      {signInNeeded && agent && !signingIn && (
        <div className="emp-composer__note" role="note">
          pi isn't signed in to <span className="emp-mono">{provider}</span>, so
          Suki can't use <span className="emp-mono">{agent.model}</span> yet.{" "}
          <button
            type="button"
            className="emp-link"
            onClick={() => void runCommand("/login", { agentId: agent.id }, "suki")}
          >
            Sign in
          </button>{" "}
          or pick another model below.
        </div>
      )}
      <div className="emp-composer emp-suki__composer">
        <div className="emp-composer__card" onKeyDownCapture={voice.onKeyDownCapture} data-running={running || undefined}>
          {voice.status}
          {coach.panel}
          <DraftFiles draft={draftKey} agentId={null} />
          <div className="emp-composer__row">
            <textarea
              ref={inputRef}
              className="emp-composer__input"
              data-orion-ui="input"
              rows={1}
              aria-label="Message Suki"
              placeholder={
                suki.pending ? "Starting Suki…" : running
                  ? "Add to what Suki is doing…"
                  : suki.threadId
                    ? "Reply to Suki"
                    : "Ask Suki…"
              }
              disabled={suki.sending}
              value={suki.pending ? "" : text}
              readOnly={voice.active}
              onChange={(e) => setText(e.target.value)}
              {...coach.events}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            <div className="emp-composer__controls">
              <AttachButton draft={draftKey} disabled={suki.sending} />
              <div className="emp-composer__choices">
                {agent && catalogue.length > 0 && (
                  <Picker
                    label={
                      shownModel && !isCopilotModel(shownModel)
                        ? (catalogue.find((m) => m.id === shownModel)?.label ?? shownModel)
                        : defaultAllowed ? "Suki's model" : "Pick a model"
                    }
                    title={suki.threadId ? "Model for this conversation, from your next message on" : "Model for this conversation"}
                    value={suki.model ?? ""}
                    onChange={(id) => setModel(id || null)}
                    options={[
                      ...(defaultAllowed ? [{
                        id: "",
                        label: suki.threadId ? "Keep this chat's model" : "Suki's model",
                        detail: <span className="emp-mono">{defaultModel}</span>,
                      }] : []),
                      ...catalogue.map((m) => ({
                        id: m.id,
                        label: m.label,
                        group: m.group ?? undefined,
                      })),
                    ]}
                  />
                )}
                <EffortPicker
                  levels={efforts}
                  value={suki.effort ?? (suki.model && suki.model !== defaultModel ? null : chat ? chat.effort : agent?.effort)}
                  onChange={setEffort}
                />
              </div>
              <div className="emp-composer__actions">
                {coach.button}
                {voice.button}
                {running && !text.trim() && attached === 0 ? (
                  <button
                    type="button"
                    className="emp-send"
                    data-stop
                    aria-label="Stop"
                    title="Stop"
                    onClick={() => void interrupt()}
                  >
                    <IconStop />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="emp-send"
                    aria-label="Send"
                    title="Send"
                    disabled={
                      voice.active ||
                      (!text.trim() && attached === 0) ||
                      draft.uploading ||
                      suki.sending
                    }
                    onClick={() => void submit()}
                  >
                    <IconSend />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
