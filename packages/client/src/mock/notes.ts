import type { Note, NoteSuggestParams, NoteText, NoteSummary, NoteWrite, NoteRevision } from "@emp/protocol";

/** Per-server fixture storage. Search and edit semantics match the daemon. */
export class DemoNotes {
  private rows = new Map<string, Note & { updatedAt: number }>();
  private next = 0;

  suggest({ note, thoughts, style }: NoteSuggestParams): NoteText {
    const lines = [note.body.trim(), thoughts.trim()].filter(Boolean).join("\n").split(/\n+|(?<=[.!?])\s+/);
    if (!lines[0]) throw new Error("Write or dictate something first.");
    const body = lines.map((line) => {
      const clean = line.replace(/^(?:um|uh)[ ,]+/i, "").trim();
      if (style === "checklist" && !/^- \[[ xX]\]/.test(clean)) return "- [ ] " + clean;
      if (style === "organize" && !/^- /.test(clean)) return "- " + clean;
      return clean;
    }).join(style === "polish" ? "\n\n" : "\n");
    return { title: note.title || lines[0].slice(0, 48), body };
  }

  list(query: string): NoteSummary[] {
    const q = query.trim().toLowerCase();
    return [...this.rows.values()]
      .filter((n) => !q || n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ body, ...n }) => ({ ...n, preview: [...body].slice(0, 200).join("") }));
  }

  get(id: string): Note {
    const n = this.rows.get(id);
    if (!n) throw new Error("Note unavailable.");
    const { updatedAt: _, ...note } = n;
    return note;
  }

  save({ id, version, title, body, parentId, suki }: NoteWrite) {
    if (id && this.get(id).version !== version) throw new Error("This note changed or was deleted elsewhere.");
    for (let parent = parentId; parent; parent = this.get(parent).parentId) {
      if (parent === id) throw new Error("A note cannot be moved inside itself or its subnotes.");
    }
    if (new TextEncoder().encode(body).length > 96 * 1024) throw new Error("Note exceeds 96 KiB. Split it into subnotes.");
    const note = { id: id ?? "note-" + ++this.next, version: "v" + ++this.next, title, body, parentId, suki };
    this.rows.set(note.id, { ...note, updatedAt: Date.now() });
    return note;
  }

  remove({ id, version }: NoteRevision) {
    const n = this.get(id);
    if (n.version !== version) throw new Error("This note changed or was deleted elsewhere.");
    for (const child of this.rows.values()) {
      if (child.parentId === id) {
        child.parentId = n.parentId;
        child.version = "v" + ++this.next;
      }
    }
    this.rows.delete(id);
  }

  selected(versions: string[]) {
    return versions.map((v) => {
      const row = [...this.rows.values()].find((n) => n.version === v);
      if (!row) throw new Error("A selected note changed or was deleted. Review Notes before sending.");
      return row.body;
    });
  }
}
