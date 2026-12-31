import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type KeyboardEvent } from "react";
import type { PromptReview } from "@emp/protocol";
import { coachEligible, proposal, type Suggestion } from "../lib/coach";
import { signIn, webPreview } from "../preview/model";
import { useClient, useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import type { useDraft } from "./ComposerParts";
import { IconSpark } from "./icons";

interface Entry {
  scope: string;
  text: string;
  original: string;
  status: "automatic" | "manual" | "done" | "dismissed" | "failed";
  review?: PromptReview;
  suggestion?: Suggestion | null;
}

type Send = () => Promise<void>;

/** Keeps the original delivery path. No review can submit a turn on its own. */
export function usePromptCoach(
  key: string,
  draft: ReturnType<typeof useDraft>,
  input: RefObject<HTMLTextAreaElement | null>,
  paused: boolean,
  target: string,
  deliver: Send,
  suki = false,
) {
  const client = useClient();
  const host = useHost();
  const store = useWorkspaceStore();
  const covered = useWorkspace((s) => !!s.settingsPage || s.layoutEditing || s.drawerOpen || (!suki && s.suki.open));
  const mode = useWorkspace((s) => host.remoteName ? "off" : s.settings.coachMode);
  const web = useWorkspace((s) => s.settings.coachWeb);
  const [composing, setComposing] = useState(false);
  const [why, setWhy] = useState(false);
  const [record, setRecord] = useState<Entry | null>(null);
  const [waiting, setWaiting] = useState(false);
  const sequence = useRef(0);
  const previous = useRef<Promise<void> | null>(null);
  const sending = useRef(false);
  const { text, setText } = draft;
  const active = mode !== "off" && !paused && !composing && !draft.files.length;
  const eligible = active && coachEligible(text);
  const scope = JSON.stringify([key, target, mode, web]);
  const entry = eligible && record?.scope === scope && record.text === text ? record : null;
  const busy = entry?.status === "automatic" || entry?.status === "manual";
  const visible = entry && entry.status !== "dismissed";
  const applied = entry && text !== entry.original;
  const review = entry?.review;

  // Reject old answers even when a user edits A → B → A, navigates or changes agent.
  useLayoutEffect(() => {
    return () => { sequence.current++; };
  }, [scope, text, active, covered]);
  useLayoutEffect(() => {
    if (record && (!entry || (covered && busy))) {
      setRecord(null);
      setWaiting(false);
      setWhy(false);
    }
  }, [record, entry, covered, busy]);

  function current() {
    const state = store.getState();
    return !covered && state.draftTexts[key] === text && !state.drafts[key]?.length &&
      state.settings.coachMode === mode && state.settings.coachWeb === web;
  }

  function start(automatic: boolean) {
    if (!eligible || busy || sending.current || !current()) return;
    const id = ++sequence.current;
    const valid = () => sequence.current === id && current();
    const base = { text, original: entry?.original ?? text, scope };
    setWhy(false);
    setRecord({ ...base, status: automatic ? "automatic" : "manual" });
    // Serialize reviews. Only the latest queued revision may leave this composer.
    previous.current = (previous.current ?? Promise.resolve()).then(async () => {
      if (!valid()) return;
      try {
        const params = { text, web: automatic ? "off" as const : web };
        const result = await (host.reviewPrompt?.(params) ?? client.request("prompts.review", params, { timeoutMs: 83000 }));
        if (!valid()) return;
        const suggestion = proposal(text, result);
        const next = automatic && suggestion?.automatic ? suggestion.text : text;
        setRecord({ ...base, text: next, review: result, status: "done", suggestion });
        if (next !== text) { store.getState().chooseMemory(key, { external: true }); setText(next); }
      } catch {
        if (valid()) setRecord({ ...base, status: "failed" });
      }
    });
  }

  useEffect(() => {
    if (mode !== "auto" || covered || !eligible || entry) return;
    const timer = setTimeout(() => start(true), 700);
    return () => clearTimeout(timer);
  }, [mode, eligible, entry, text, scope, covered]);

  function dismiss() {
    sequence.current++;
    setWaiting(false);
    setWhy(false);
    setRecord({ scope, text, original: text, status: "dismissed" });
  }

  function undo() {
    if (!entry || !current()) return;
    sequence.current++;
    setWhy(false);
    setWaiting(false);
    setText(entry.original);
    setRecord({ scope, text: entry.original, original: entry.original, status: "dismissed" });
    input.current?.focus();
  }

  function apply() {
    if (!entry?.suggestion || !current()) return;
    store.getState().chooseMemory(key, { external: true });
    setText(entry.suggestion.text);
    setRecord({ ...entry, text: entry.suggestion.text });
    input.current?.focus();
  }

  async function sendNow(send: Send) {
    if (sending.current || composing) return;
    sending.current = true;
    dismiss();
    try { await send(); } finally { sending.current = false; }
  }

  function submit(alternate?: Send) {
    if (waiting || composing || sending.current) return;
    if (!alternate && entry?.status === "automatic") setWaiting(true);
    else void sendNow(alternate ?? deliver);
  }

  // Only the user's Send arms this effect. Wait at most 800ms for an existing
  // Auto check. On completion the new render supplies the visible draft and
  // its matching sent() snapshot. Editing or leaving cancels the deferred send.
  useEffect(() => {
    if (!waiting || !entry) return;
    if (covered || !current()) { setWaiting(false); return; }
    if (!busy) { void sendNow(deliver); return; }
    const id = sequence.current;
    const timer = setTimeout(() => {
      if (id === sequence.current && current()) void sendNow(deliver);
    }, 800);
    return () => clearTimeout(timer);
  }, [waiting, entry, busy, covered]);

  const events = {
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
    onKeyDownCapture(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (e.key !== "Escape" || e.nativeEvent.isComposing || !visible) return;
      e.preventDefault();
      e.stopPropagation();
      if (applied) undo();
      else dismiss();
    },
  };

  const label = web === "off" ? "Web off" : web === "always" ? "Always check the web" : "Web when useful";
  const button = mode !== "off" && !paused && (
    <button type="button" className="emp-icon-button emp-review" aria-label="Review prompt"
      data-on={mode === "auto" || visible || undefined}
      title={applied ? "Undo to review the original again" : eligible || !text ? "Review prompt with ChatGPT via Pi · " + label + " · Settings → Threads" : "Review needs plain text without files, commands, paths or sensitive information."}
      disabled={!eligible || busy || waiting || !!applied} onClick={() => { start(false); input.current?.focus(); }}>
      <IconSpark /><span>Review</span>
    </button>
  );

  const edit = entry?.suggestion && review?.edit;
  const source = review?.source;
  const panel = visible && (
    <div className="emp-coach" aria-label="Prompt Coach" role="region">
      <div className="emp-coach__row">
        <span className="emp-coach__text" role="status">
          {busy ? (waiting ? "Checking before send…" : entry.status === "manual" && web !== "off" ? "Reviewing · " + label + "…" : "Reviewing with Pi…")
            : entry.status === "failed" ? "Review unavailable. Check Pi and your ChatGPT sign-in."
            : edit ? <>
              {applied && <strong>Applied · </strong>}
              {edit.to.startsWith(edit.from + " ")
                ? <>{edit.from}<ins>{edit.to.slice(edit.from.length)}</ins></>
                : <><del>{edit.from}</del> → <ins>{edit.to}</ins></>}
            </>
            : review?.question ?? (review?.edit ? "Kept your wording to protect a constraint." : review?.lesson)}
        </span>
        <div className="emp-coach__actions">
          {review && (edit || review.question || review.edit || source) && (
            <button type="button" className="emp-link" aria-expanded={why} onClick={() => setWhy(!why)}>{source ? "Why? · Source" : "Why?"}</button>
          )}
          {applied ? <button type="button" className="emp-link" onClick={undo}>Undo</button> : <>
            {edit && <button type="button" className="emp-button emp-button--small emp-button--primary" onClick={apply}>Apply</button>}
            {(busy || edit) && <button type="button" className="emp-link" onClick={() => void sendNow(deliver)}>Send original</button>}
            <button type="button" className="emp-link" onClick={dismiss}>{edit ? "Keep mine" : "Dismiss"}</button>
          </>}
        </div>
      </div>
      {why && review && (
        <div className="emp-coach__lesson">
          {(edit || review.question || review.edit) && <span>{review.lesson}</span>}
          {source?.url.startsWith("https://") && (
            <button type="button" className="emp-link" title={source.url} onClick={(e) => {
              const target = webPreview(source.url);
              if (host.preview && target && !signIn(target.value) && !e.metaKey && !e.ctrlKey && !e.shiftKey) store.getState().openPreview(target);
              else if (target) void host.openExternal?.(target.value);
            }}>{source.title} ↗</button>
          )}
        </div>
      )}
    </div>
  );
  return { button, panel, events, submit };
}
