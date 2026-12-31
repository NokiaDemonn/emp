//! Keep the hierarchy, share permissions and edit conflicts in the daemon so all clients
//! (including a paired phone) see the same notes.
use anyhow::{Result, bail, ensure};
use emp_protocol::{Note, NoteRevision, NoteSummary, NoteWrite};
use rusqlite::{Connection, OptionalExtension, Row, params};
use ulid::Ulid;

use super::Store;
use crate::now_ms;

const STALE: &str = "This note changed or was deleted elsewhere.";
const FIELDS: &str = "id,version,parent_id,title,body,suki";

fn row(r: &Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: r.get(0)?,
        version: r.get(1)?,
        parent_id: r.get(2)?,
        title: r.get(3)?,
        body: r.get(4)?,
        suki: r.get(5)?,
    })
}

fn read(conn: &Connection, id: &str, shared_only: bool) -> Result<Option<Note>> {
    Ok(conn
        .query_row(
            &format!("SELECT {FIELDS} FROM notes WHERE id=?1 AND (NOT ?2 OR suki)"),
            (id, shared_only),
            row,
        )
        .optional()?)
}

impl Store {
    pub fn note(&self, id: &str, shared_only: bool) -> Result<Note> {
        read(&self.conn, id, shared_only)?.ok_or_else(|| anyhow::anyhow!("Note unavailable."))
    }

    /// The usual listing only reads previews. Case-fold in Rust for non-ASCII search.
    pub fn notes(&self, query: &str, shared_only: bool) -> Result<Vec<NoteSummary>> {
        let query = query.trim().to_lowercase();
        let mut statement = self.conn.prepare(
            "SELECT id, version, parent_id, title, CASE WHEN ?1 THEN substr(body,1,200) ELSE body END,
                    suki, updated_at FROM notes WHERE NOT ?2 OR suki ORDER BY updated_at DESC, id",
        )?;
        let mut rows = statement.query((query.is_empty(), shared_only))?;
        let mut results = Vec::new();
        while let Some(r) = rows.next()? {
            let note = row(r)?;
            if !query.is_empty()
                && !note.title.to_lowercase().contains(&query)
                && !note.body.to_lowercase().contains(&query)
            {
                continue;
            }
            results.push(NoteSummary {
                id: note.id,
                version: note.version,
                parent_id: note.parent_id,
                title: note.title,
                preview: note.body.chars().take(200).collect(),
                suki: note.suki,
                updated_at: r.get(6)?,
            });
        }
        Ok(results)
    }

    pub fn save_note(&mut self, draft: NoteWrite) -> Result<Note> {
        ensure!(
            draft.title.chars().count() <= 240,
            "Use a shorter note title (up to 240 characters)."
        );
        ensure!(
            draft.body.len() <= 96 * 1024,
            "Note exceeds 96 KiB. Split it into subnotes."
        );
        ensure!(
            !draft.body.contains('\0') && !draft.title.contains('\0'),
            "Remove null characters from the note."
        );
        let tx = self.conn.transaction()?;
        let id = match (&draft.id, &draft.version) {
            (None, None) => Ulid::new().to_string(),
            (Some(id), Some(version)) => {
                let current = read(&tx, id, false)?.ok_or_else(|| anyhow::anyhow!(STALE))?;
                // A dropped connection can lose the reply to a successful write.
                if current.parent_id == draft.parent_id
                    && current.title == draft.title
                    && current.body == draft.body
                    && current.suki == draft.suki
                {
                    return Ok(current);
                }
                ensure!(current.version == *version, STALE);
                id.clone()
            }
            _ => bail!("An edit requires the note ID and version."),
        };
        if let Some(parent) = &draft.parent_id {
            let (exists, cycle): (bool, bool) = tx.query_row(
                "WITH RECURSIVE ancestors(id, parent_id) AS (
                    SELECT id, parent_id FROM notes WHERE id=?1
                    UNION SELECT n.id, n.parent_id FROM notes n JOIN ancestors a ON n.id=a.parent_id
                ) SELECT EXISTS(SELECT 1 FROM ancestors), EXISTS(SELECT 1 FROM ancestors WHERE id=?2)",
                (parent, &id), |r| Ok((r.get(0)?,r.get(1)?))
            )?;
            ensure!(exists, "The parent note no longer exists.");
            ensure!(
                !cycle,
                "A note cannot be moved inside itself or its subnotes."
            );
        }
        let version = Ulid::new().to_string();
        tx.execute(
            "INSERT INTO notes (id,version,parent_id,title,body,suki,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(id) DO UPDATE SET version=excluded.version, parent_id=excluded.parent_id,
                title=excluded.title, body=excluded.body, suki=excluded.suki, updated_at=excluded.updated_at",
            params![id,version,draft.parent_id,draft.title,draft.body,draft.suki,now_ms()],
        )?;
        tx.commit()?;
        Ok(Note {
            id,
            version,
            parent_id: draft.parent_id,
            title: draft.title,
            body: draft.body,
            suki: draft.suki,
        })
    }

    pub fn delete_note(&mut self, revision: NoteRevision) -> Result<()> {
        let tx = self.conn.transaction()?;
        let note = read(&tx, &revision.id, false)?.ok_or_else(|| anyhow::anyhow!(STALE))?;
        ensure!(note.version == revision.version, STALE);
        // Promote only direct children. Refresh their versions so a stale editor cannot
        // recreate a deleted link or silently move the child back.
        tx.execute(
            "UPDATE notes SET parent_id=?1,version=hex(randomblob(16)) WHERE parent_id=?2",
            (note.parent_id, &note.id),
        )?;
        tx.execute("DELETE FROM notes WHERE id=?1", [&note.id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn selected_notes(&self, versions: &[String]) -> Result<Vec<Note>> {
        if versions.is_empty() {
            return Ok(Vec::new());
        }
        ensure!(versions.len() <= 3, "Choose up to three notes per message.");
        let mut stmt = self
            .conn
            .prepare(&format!("SELECT {FIELDS} FROM notes WHERE version=?1"))?;
        versions
            .iter()
            .map(|version| {
                stmt.query_row([version], row).optional()?.ok_or_else(|| {
                    anyhow::anyhow!(
                        "A selected note changed or was deleted. Review Notes before sending."
                    )
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(name: &str, parent: Option<&Note>) -> NoteWrite {
        NoteWrite {
            title: name.into(),
            parent_id: parent.map(|p| p.id.clone()),
            ..Default::default()
        }
    }

    fn edit(note: &Note) -> NoteWrite {
        NoteWrite {
            id: Some(note.id.clone()),
            version: Some(note.version.clone()),
            parent_id: note.parent_id.clone(),
            title: note.title.clone(),
            body: note.body.clone(),
            suki: note.suki,
        }
    }

    fn revision(note: &Note) -> NoteRevision {
        NoteRevision {
            id: note.id.clone(),
            version: note.version.clone(),
        }
    }

    #[test]
    fn nested_notes_persist_search_and_survive_removal_of_a_parent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("emp.db");
        let mut s = Store::open(&path).unwrap();
        let a = s.save_note(new("Ideas", None)).unwrap();
        let b = s.save_note(new("Launch", Some(&a))).unwrap();
        let c = s
            .save_note(NoteWrite {
                body: format!("{} CAFÉ 100%_\n- [ ] Call", "🏔".repeat(240)),
                ..new("Plan", Some(&b))
            })
            .unwrap();
        let d = s.save_note(new("Call", Some(&c))).unwrap();
        drop(s);
        let mut s = Store::open(&path).unwrap();
        let found = s.notes(" café 100%_", false).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].preview.chars().count(), 200);
        assert_eq!(found[0].parent_id.as_deref(), Some(b.id.as_str()));
        assert_eq!(s.note(&c.id, false).unwrap().body, c.body);
        for parent in [&a, &d] {
            assert!(
                s.save_note(NoteWrite {
                    parent_id: Some(parent.id.clone()),
                    ..edit(&a)
                })
                .is_err()
            );
        }
        assert!(
            s.save_note(NoteWrite {
                parent_id: Some("missing".into()),
                ..new("bad", None)
            })
            .is_err()
        );
        s.delete_note(revision(&b)).unwrap();
        let child = s.note(&c.id, false).unwrap();
        assert_eq!(child.parent_id, Some(a.id.clone()));
        assert_eq!(s.note(&d.id, false).unwrap().parent_id, Some(c.id.clone()));
        assert_ne!(child.version, c.version);
        assert!(s.save_note(edit(&c)).is_err());
        s.delete_note(revision(&a)).unwrap();
        assert_eq!(s.note(&c.id, false).unwrap().parent_id, None);
        assert_eq!(s.notes("", false).unwrap().len(), 2);
    }

    #[test]
    fn sharing_is_per_note_and_per_message_selection_is_versioned() {
        let mut s = Store::open_in_memory().unwrap();
        let a = s.save_note(new("Private", None)).unwrap();
        let b = s
            .save_note(NoteWrite {
                suki: true,
                ..new("Visible", Some(&a))
            })
            .unwrap();
        let c = s.save_note(new("Private child", Some(&b))).unwrap();
        assert!(s.note(&a.id, true).is_err());
        assert!(s.selected_notes(&vec![a.version.clone(); 4]).is_err());
        assert!(s.note(&c.id, true).is_err());
        assert_eq!(s.notes("", true).unwrap().len(), 1);
        assert_eq!(s.note(&b.id, true).unwrap().title, "Visible");
        assert_eq!(
            s.selected_notes(std::slice::from_ref(&c.version))
                .unwrap()
                .len(),
            1
        );
        let updated = s
            .save_note(NoteWrite {
                suki: false,
                ..edit(&b)
            })
            .unwrap();
        assert!(s.note(&b.id, true).is_err());
        assert!(s.selected_notes(&[a.version, b.version.clone()]).is_err());
        assert!(s.delete_note(revision(&b)).is_err());
        assert!(
            s.save_note(NoteWrite {
                body: "Stale".into(),
                ..edit(&b)
            })
            .is_err()
        );
        assert_eq!(
            s.save_note(NoteWrite {
                suki: false,
                ..edit(&b)
            })
            .unwrap()
            .version,
            updated.version
        );
        assert!(
            s.save_note(NoteWrite {
                body: "x".repeat(96 * 1024 + 1),
                ..edit(&updated)
            })
            .is_err()
        );
        assert!(
            s.save_note(NoteWrite {
                title: "x".repeat(241),
                ..edit(&updated)
            })
            .is_err()
        );
        assert!(s.notes("", true).unwrap().is_empty());
    }
}
