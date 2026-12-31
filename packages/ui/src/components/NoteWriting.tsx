import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Note, NoteStyle, NoteText } from "@emp/protocol";
import { useClient, useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import { isCurrent, noteChatPrompt, sameText, writingModel, type NoteWriter } from "../store/noteWriter";
import { coordinatorAgent } from "../store/workspace";
import { ConfirmButton, Segmented } from "./controls";
import { useDictation } from "./Dictation";
import { IconClose, IconSuki } from "./icons";

/** Keep the writing prompt mounted so the mic can start from a single user
 * gesture, even with the panel closed. Voice never triggers a model call. */
export function useNoteWriting(note: Note, disabled: boolean) {
  const client = useClient();
  const host = useHost();
  const store = useWorkspaceStore();
  const book = useWorkspace((s) => s.notebook);
  const agent = useWorkspace(coordinatorAgent);
  const [chat, setChat] = useState(false);
  const writer = book.writer(note.id);
  const { open, thoughts, style, review, pending, undo, error } = useStore(writer.state);
  const input = useRef<HTMLTextAreaElement>(null);
  const model = writingModel(agent);
  const modelName = model === "openai/gpt-6.1-sol" ? "OpenAI GPT-6.1" : model;
  const voice = useDictation("note:" + note.id, input, disabled || pending || !!review, false, {
    label: "Dictate note", reveal: writer.open,
    read: () => writer.state.getState().thoughts, write: writer.setThoughts,
  });
  const locked = disabled || pending || voice.active;
  const hasWords = !!thoughts.trim();
  const existing = !!note.body.trim();
  const ask = () => {
    if (locked) return;
    if (!chat) {
      void writer.suggest(model, (params) =>
        host.suggestNote?.(params) ?? client.request("notes.suggest", params, { timeoutMs: 95_000 }));
      return;
    }
    void writer.suggest(model, async (params) => {
      const s = store.getState();
      if (s.activeTab !== "page:notes" || s.suki.sending || s.suki.pending || !agent || agent !== coordinatorAgent(s)) {
        throw new Error("Check Suki’s current conversation and try again.");
      }
      // No private note is placed in a chat composer or its automatic coach.
      // The user chose a new saved chat and explicitly pressed Send to Suki.
      s.setSukiOpen(true);
      s.selectSukiChat(null);
      const sent = await s.sendToSuki(noteChatPrompt(params));
      const { threadId, error } = store.getState().suki;
      if (!sent || !threadId) throw new Error(error || "Check Suki chat. Your words are still here.");
      return { threadId };
    });
  };

  useLayoutEffect(() => {
    if (open && !review && input.current) {
      input.current.focus({ preventScroll: true });
      input.current.setSelectionRange(input.current.value.length, input.current.value.length);
    }
  }, [open, !!review]);
  useLayoutEffect(() => {
    if (voice.active && input.current) input.current.scrollTop = input.current.scrollHeight;
  }, [thoughts, voice.active]);

  const controls = <div className="emp-note-writing-actions">
    {!review && voice.button}
    <button type="button" aria-expanded={open} className="emp-button emp-button--ghost emp-note-suki"
      disabled={disabled || voice.active} onClick={open ? writer.close : writer.open}>
      <IconSuki />{pending ? "Writing…" : review ? "Review draft" : !open && hasWords ? "Resume draft" : existing ? "Refine with Suki" : "Write with Suki"}
    </button>
  </div>;

  const panel = <>
    <section className="emp-note-writing" hidden={!open} aria-label="Write with Suki"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !voice.active && !e.defaultPrevented) {
          e.preventDefault();
          writer.close();
        }
      }}>
      {review ? <Review writer={writer} note={note} disabled={disabled} /> : <>
        {voice.status}
        <div className="emp-note-writing-head">
          <Segmented<NoteStyle> label="Writing style" value={style} options={[
            ["polish", "Polish"], ["organize", "Organize"], ["checklist", "Task list"],
          ]} disabled={pending} onChange={(value) => writer.state.setState({ style: value })} />
          {!voice.active && <button type="button" className="emp-icon-button" aria-label="Close writing panel"
            title="Close and keep your words" onClick={writer.close}><IconClose /></button>}
        </div>
        <textarea ref={input} rows={3} className="emp-note-thoughts" aria-label="Thoughts for Suki"
          placeholder={voice.active ? "Speak naturally. Your words will appear here…" : existing
            ? "Add an idea or tell Suki what to change. Leave blank for a light edit."
            : "Talk through an idea or type a few rough thoughts…"}
          readOnly={locked} value={thoughts} onChange={(e) => writer.setThoughts(e.target.value)}
          onKeyDown={(e) => {
            if (!chat && (e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              ask();
            }
          }} />
        <div className="emp-note-writing-foot">
          {pending ? <>
            <span role="status">{chat ? "Starting Suki chat…" : "Suki is drafting…"}</span>
            {!chat && <button type="button" className="emp-button" onClick={writer.stop}>Cancel</button>}
          </> : <>
            {hasWords && !voice.active && <ConfirmButton label="Clear" confirm="Clear words?" className="emp-link" onConfirm={writer.clear} />}
            <div className="emp-note-writing-buttons">
              {hasWords && <button type="button" className="emp-button" disabled={locked} onClick={writer.insert}
                title="Append your words to the note without sending them to Suki">Add as written</button>}
              <button className="emp-button emp-button--primary" type="button" disabled={locked || (chat && !agent) || (!hasWords && !existing)}
                onClick={ask} title={chat ? "Start a new conversation with this note and your words" : "Review Suki’s draft before applying (⌘Enter)"}>
                {chat ? "Send to Suki" : existing ? "Refine note" : "Draft note"}</button>
            </div>
          </>}
        </div>
        <div className="emp-note-writing-info">
          <span title={chat ? agent?.harness : model}>{voice.active ? "Your Mac transcribes your voice. Nothing is sent to Suki while you speak." :
            chat ? `Send this note and your words to a new saved chat with Suki (${agent?.model || agent?.harness || "default model"}).` :
            `One-time edit with ${modelName} via Pi. Only this note and your words are sent.`}</span>
          {agent && !host.remoteName && !voice.active && !pending &&
            <button className="emp-link" type="button" onClick={() => setChat(!chat)}>{chat ? "Use one-time edit" : "Use Suki chat"}</button>}
        </div>
      </>}
      {error && <p className="emp-note-writing-error" role="alert">{error}</p>}
    </section>
    {!open && undo && sameText(note, undo.after) && <div className="emp-note-writing-undo" role="status">
      Note updated <button type="button" className="emp-link" disabled={disabled} onClick={writer.undo}>Undo</button>
      <button type="button" aria-label="Dismiss undo" className="emp-icon-button"
        onClick={() => writer.state.setState({ undo: null })}><IconClose /></button>
    </div>}
  </>;
  return { controls, panel, active: voice.active, scratch: !!review || hasWords, onKeyDownCapture: voice.onKeyDownCapture };
}

function Review({ writer, note, disabled }: { writer: NoteWriter; note: Note; disabled: boolean }) {
  const review = useStore(writer.state, (s) => s.review)!;
  const [view, select] = useState<"draft" | "original">("draft");
  const draft = view === "draft";
  const thoughts = useStore(writer.state, (s) => s.thoughts);
  const spoken = !review.before.body.trim() && !!thoughts.trim();
  const text = draft ? review.after : spoken ? { title: review.before.title, body: thoughts } : review.before;
  const stale = !isCurrent(note, review.before);
  function change(patch: Partial<NoteText>) {
    writer.state.setState({ review: { ...review, after: { ...review.after, ...patch } }, error: "" });
  }
  return <>
    <div className="emp-note-writing-head">
      <Segmented<"draft" | "original"> label="Compare note" value={view}
        options={[[ "draft", "Suki’s draft" ], [ "original", spoken ? "My words" : "Original" ]]} onChange={select} />
      <button className="emp-icon-button" type="button" aria-label="Close writing panel" title="Close and keep this draft" onClick={writer.close}><IconClose /></button>
    </div>
    <input className="emp-note-proposal-title" aria-label="Draft title" maxLength={240} value={text.title}
      readOnly={!draft} placeholder="Untitled" onChange={(e) => change({ title: e.target.value })} />
    <textarea className="emp-note-thoughts emp-note-proposal" key={view} aria-label="Draft body"
      rows={7} readOnly={!draft} value={text.body} onChange={(e) => change({ body: e.target.value })} />
    {stale && <p role="alert" className="emp-note-writing-error">The note changed. Copy any wording you want to keep or go back and try again.</p>}
    <div className="emp-note-writing-foot">
      {(!review.fromChat || !!thoughts) && <button type="button" className="emp-link" onClick={writer.back}>Back to my words</button>}
      <div className="emp-note-writing-buttons">
        {spoken ? <button type="button" className="emp-button" disabled={stale || disabled} onClick={writer.insert}>Use my words</button> :
          <button type="button" className="emp-button" onClick={() => { writer.back(); writer.close(); }}>Keep original</button>}
        {review.fromChat && review.before.body && <button type="button" className="emp-button" disabled={stale || disabled || !draft || !text.body.trim()}
          onClick={writer.appendReply}>Append</button>}
        <button type="button" className="emp-button emp-button--primary" disabled={stale || disabled || !draft || !text.body.trim()}
          onClick={writer.apply}>{review.fromChat && review.before.body ? "Replace text" : "Apply draft"}</button>
      </div>
    </div>
  </>;
}
