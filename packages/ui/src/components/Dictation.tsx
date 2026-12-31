import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { DictationSession } from "../host";
import { insertSpeech } from "../lib/dictation";
import { useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import { IconClose, IconMic } from "./icons";

type Phase = "starting" | "listening" | "finishing";
interface Capture {
  session?: DictationSession;
  original: string;
  edit?: ReturnType<typeof insertSpeech>;
  start: number;
  end: number;
}

/** A non-chat editor can supply its own per-instance scratch text. */
interface DictationField {
  label: string;
  reveal(): void;
  read(): string;
  write(text: string): void;
}

/** Keep spoken text in the same draft as typed text. Interruptions stop the mic,
 * but only an explicit Cancel or Escape rolls back the user's dictation. */
export function useDictation(
  key: string, input: RefObject<HTMLTextAreaElement | null>, disabled: boolean, suki = false, field?: DictationField,
) {
  const { dictate } = useHost();
  const store = useWorkspaceStore();
  const read = () => field ? field.read() : store.getState().draftTexts[key] ?? "";
  const write = (value: string) => field ? field.write(value) : store.getState().setDraftText(key, value);
  const covered = useWorkspace((s) => !!s.settingsPage || s.layoutEditing || s.drawerOpen || (!suki && s.suki.open));
  const enabled = !!dictate && !disabled && !covered;
  const capture = useRef<Capture | null>(null);
  const selection = useRef<[number, number] | null>(null);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    setPhase(null);
    setError(null);
    return () => {
      const previous = capture.current;
      capture.current = null;
      selection.current = null;
      previous?.session?.cancel();
    };
  }, [key, enabled]);

  useLayoutEffect(() => {
    if (!selection.current || !input.current) return;
    input.current.focus({ preventScroll: true });
    input.current.setSelectionRange(...selection.current);
    selection.current = null;
  }, [input, phase]);

  function reset(message: string | null = null) {
    const current = capture.current;
    if (current) {
      const caret = current.edit?.caret;
      selection.current = caret == null ? [current.start, current.end] : [caret, caret];
    }
    capture.current = null;
    setPhase(null);
    setError(message);
  }

  function cancel() {
    const take = capture.current;
    if (take?.edit && read() === take.edit.text) {
      write(take.original);
      take.edit = undefined;
    }
    reset();
    take?.session?.cancel();
  }

  function finish() {
    if (!capture.current || phase !== "listening") return;
    setPhase("finishing");
    capture.current.session?.finish();
  }

  function toggle() {
    if (capture.current) return phase === "starting" ? cancel() : finish();
    const el = input.current;
    if (!enabled || !dictate || !el) return;
    // A hidden scratch field may retain a selection from the previous visit.
    // Start another take at the end unless the owner has a visible selection.
    if (field && el.closest("[hidden]")) el.setSelectionRange(el.value.length, el.value.length);
    field?.reveal();
    const take: Capture = { original: el.value, start: el.selectionStart, end: el.selectionEnd };
    capture.current = take;
    setPhase("starting");
    setError(null);
    el.focus({ preventScroll: true });
    try {
      take.session = dictate(({ kind, text }) => {
        if (capture.current !== take) return;
        if (kind === "error") return reset(text);
        if (kind === "cancelled") return reset();
        if (kind === "listening" || kind === "finishing") return setPhase(kind);
        // The recognizer can revise the current phrase. Always splice its
        // complete text into the original selection, never into the last edit.
        if (read() !== (take.edit?.text ?? take.original)) {
          reset("The draft changed. Please dictate again.");
          take.session?.cancel();
          return;
        }
        if (text.trim()) {
          take.edit = insertSpeech(take.original, take.start, take.end, text);
          write(take.edit.text);
        }
        if (kind === "final") reset();
      });
    } catch {
      reset("Couldn't start dictation. Try again.");
    }
  }

  function onKeyDownCapture(e: KeyboardEvent<HTMLDivElement>) {
    if (!enabled || e.nativeEvent.isComposing) return;
    if (e.metaKey && e.shiftKey && !e.altKey && e.code === "KeyM") {
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if (capture.current && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (capture.current && e.target === input.current && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      finish();
    }
  }

  const label = phase === "starting" ? "Cancel dictation" : phase ? "Finish dictation" : field?.label ?? "Dictate message";
  const active = phase !== null;
  const button = dictate && (
    <button
      type="button" className={field ? "emp-button emp-button--ghost emp-voice-note" : "emp-icon-button emp-mic"} aria-label={label} title={label + " (⌘⇧M)"}
      aria-pressed={active} aria-keyshortcuts="Meta+Shift+M" disabled={!enabled || phase === "finishing"} onClick={toggle}
    >
      <IconMic />{field && <span>{active ? "Stop" : "Dictate"}</span>}
    </button>
  );
  const status = active ? (
    <div className="emp-dictation">
      <span role="status">{phase === "starting" ? "Starting dictation…" : phase === "finishing" ? "Finishing…" : "Listening…"}</span>
      <button type="button" className="emp-link" onClick={cancel}>Cancel</button>
      {phase === "listening" && <button type="button" className="emp-link" onClick={finish}>Done</button>}
    </div>
  ) : error ? (
    <div className="emp-dictation">
      <span role="alert">{error}</span>
      <button type="button" aria-label="Dismiss dictation error" className="emp-icon-button" onClick={() => setError(null)}><IconClose /></button>
    </div>
  ) : null;
  return { active, button, status, onKeyDownCapture };
}
