//! Workspace notes are distinct from preferences. A share always names one revision.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Note {
    pub id: String,
    pub version: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub body: String,
    /// Only this note is available through the coordinator's read tools.
    pub suki: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NoteSummary {
    pub id: String,
    pub version: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub preview: String,
    pub suki: bool,
    #[ts(type = "number")]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NoteWrite {
    /// Both null when creating a note. Updates require the last version read.
    pub id: Option<String>,
    pub version: Option<String>,
    pub parent_id: Option<String>,
    pub title: String,
    pub body: String,
    pub suki: bool,
}

#[derive(Debug, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct NoteQuery {
    #[serde(default)]
    pub query: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct NoteId {
    pub id: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct NoteRevision {
    pub id: String,
    pub version: String,
}

/// Only the text of one note crosses the writing boundary. No IDs or permissions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export)]
pub struct NoteText {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NoteStyle {
    Polish,
    Organize,
    Checklist,
}

/// A one-shot suggestion. Saving the result is a separate owner action.
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export)]
pub struct NoteSuggestParams {
    pub note: NoteText,
    pub thoughts: String,
    pub style: NoteStyle,
    pub model: String,
}
