import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Thread } from "@emp/protocol";
import { cleanTitle } from "../lib/format";
import { useWorkspace } from "../store/context";
import { customTitle, threadTitle } from "../store/threadTitles";
import type { ThreadEditor } from "../store/workspace";
import { Transfer } from "./Transfer";
import { IconClose } from "./icons";
import { PhoneSheet, useCompact } from "./PhoneSheet";

/** Use the native dialog's focus containment and Escape handling above the scrollable banners. */
export function ThreadDialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const compact = useCompact();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    return () => el.close();
  }, [compact]);
  if (compact) return <PhoneSheet title={title} close={close}>{children}</PhoneSheet>;
  return (
    <dialog className="emp-thread-dialog" ref={dialog} aria-label={title} onCancel={(e) => { e.preventDefault(); close(); }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="emp-icon-button" aria-label="Close" onClick={close}><IconClose /></button>
      </header>
      {children}
    </dialog>
  );
}

/** Undefined leaves the current name alone. Null explicitly resumes automatic titles. */
export function useTitleEditor(thread?: Thread | null, focus = false, busy = false) {
  const rename = useWorkspace((s) => s.renameThread);
  const edits = useWorkspace((s) => s.titleEdits);
  const [draft, setDraft] = useState<string | null>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) {
      input.current?.focus();
      input.current?.select();
    }
  }, [focus]);

  const current = thread ? threadTitle(thread, edits) : "";
  const automatic = cleanTitle(thread?.automaticTitle ?? thread?.title);
  const value = draft === undefined ? current : draft ?? automatic;
  const title = value.trim();
  const dirty = draft !== undefined && (draft === null || title !== current);
  const tooLong = dirty && draft !== null && [...title].length > 200;
  const valid = !dirty || (!!title && !tooLong);

  async function save() {
    if (!valid || saving) return false;
    if (!thread || !dirty) return true;
    setSaving(true);
    const message = await rename(thread, draft === null ? null : title);
    setSaving(false);
    setError(message);
    return !message;
  }

  const field = thread && (
    <div className="emp-thread-title">
      <div className="emp-thread-title__label">
        <span>Thread title</span>
        {customTitle(thread, edits) && (
          <button className="emp-link" type="button" disabled={busy || saving || draft === null}
            onClick={() => { setError(null); setDraft(null); }}>Use automatic title</button>
        )}
      </div>
      <input ref={input} className="emp-input" aria-label="Thread title" placeholder="Thread title"
        autoComplete="off" disabled={busy || saving} value={value} aria-invalid={!valid}
        onKeyDown={(e) => { if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault(); }}
        onChange={(e) => { setDraft(e.target.value); setError(null); }} />
      {(tooLong || error) && <span role="alert">{tooLong ? "Use 200 characters or fewer." : error}</span>}
    </div>
  );
  return { title, field, valid, dirty, saving, save };
}

export function ThreadEditorDialog() {
  const editor = useWorkspace((s) => s.threadEditor);
  const edit = useWorkspace((s) => s.setThreadEditor);
  if (editor?.mode === "transfer" || editor?.mode === "review") return <ThreadDialog title="Continue with another agent" close={() => edit(null)}>
    <Transfer key={editor.thread.id} thread={editor.thread} review={editor.mode === "review"} folder={editor.folder ?? null} close={() => edit(null)} />
  </ThreadDialog>;
  return editor && <Editor key={editor.thread.id} {...editor} close={() => edit(null)} />;
}

function Editor({ thread, mode, close }: ThreadEditor & { close(): void }) {
  const [saving, setSaving] = useState(false);
  const editor = useTitleEditor(thread, true, saving);
  const setSaved = useWorkspace((s) => s.setThreadSaved);
  const [error, setError] = useState<string | null>(null);
  const title = mode === "save" ? "Save thread" : mode === "editSaved" ? "Edit saved thread" : "Rename thread";
  async function submit(remove = false) {
    if (saving) return;
    setSaving(true);
    setError(null);
    if (!remove && !(await editor.save())) {
      setSaving(false);
      return;
    }
    if (remove || mode === "save") {
      const message = await setSaved(thread, !remove);
      if (message) {
        setError(!remove && editor.dirty ? `The title changed, but the thread couldn’t be saved. ${message}` : message);
        setSaving(false);
        return;
      }
    }
    close();
  }
  return (
    <ThreadDialog title={title} close={() => { if (!saving) close(); }}>
      <form className="emp-thread-editor" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {editor.field}
        {mode === "save" && <p className="emp-note">Changing the title renames this thread everywhere in EMP.</p>}
        {mode === "editSaved" && <p className="emp-note">Removing a thread from Saved keeps it in Threads.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="emp-thread-editor__actions">
          {mode === "editSaved" && (
            <button type="button" className="emp-link" disabled={saving} onClick={() => void submit(true)}>Remove from Saved</button>
          )}
          <span className="emp-row__spacer" />
          {mode !== "editSaved" && <button type="button" className="emp-button emp-button--ghost" disabled={saving} onClick={close}>Cancel</button>}
          <button type="submit" className="emp-button emp-button--primary"
            disabled={(mode === "rename" && !editor.dirty) || !editor.valid || saving}>
            {mode === "editSaved" ? "Done" : "Save"}
          </button>
        </div>
      </form>
    </ThreadDialog>
  );
}
