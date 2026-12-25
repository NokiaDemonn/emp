//! Project-scoped reference lookup and evidence observed by EMP.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CodeLookup {
    pub target: crate::MemoryTarget,
    /// Exact identifier, path:line, or path#identifier.
    pub query: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CodeReference {
    pub project_id: String,
    pub path: String,
    pub line: u32,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CodeExcerpt {
    pub source: CodeReference,
    pub start: u32,
    pub end: u32,
    pub declaration: bool,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CodeMatches {
    pub matches: Vec<CodeExcerpt>,
    pub limited: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum CheckState {
    Passed,
    Failed,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Freshness {
    Current,
    Unknown,
    Stale,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunCheck {
    pub label: String,
    pub result: CheckState,
    /// A previous result is stale if the relevant saved source set has changed.
    pub freshness: Freshness,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnChanges {
    pub added: Vec<String>,
    pub edited: Vec<String>,
    pub removed: Vec<String>,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnReport {
    pub id: String,
    #[ts(type = "number")]
    pub at: i64,
    pub input_bytes: u32,
    pub context_bytes: u32,
    pub context_limit: u32,
    pub attachments: u32,
    pub preferences: u32,
    pub references: Vec<CodeReference>,
    pub checks: Vec<RunCheck>,
    /// Source metadata observed between dispatch and completion, including concurrent edits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub changes: Option<TurnChanges>,
    pub repeated_failures: u32,
    /// Per coordinator request, shared by worker starts and messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dispatches: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dispatch_limit: Option<u32>,
    pub stopped: bool,
    pub failed: bool,
}
