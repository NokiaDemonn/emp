//! EMP preferences are local. Only the exact revisions selected in a composer may leave it.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::Harness;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
#[ts(export)]
pub enum MemoryScope {
    Project(String),
    /// Read legacy preference rows without changing their scope or disclosing them to projects.
    Design(String),
    Agent(String),
    Personal,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryEntry {
    pub id: String,
    /// Unique for each edit, including changes of scope.
    pub version: String,
    pub scope: MemoryScope,
    pub text: String,
    pub manual: bool,
    /// A suggested replacement stays out of automatic recall until owner review.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub conflicts_with: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub skill: Option<MemorySkill>,
    pub source_thread: Option<String>,
    pub source_harness: Option<Harness>,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryPolicy {
    pub learning: bool,
    pub recall: bool,
}

impl Default for MemoryPolicy {
    fn default() -> Self {
        Self {
            learning: true,
            recall: true,
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryTarget {
    pub thread_id: Option<String>,
    pub project_id: Option<String>,
    pub agent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryLibrary {
    pub policy: MemoryPolicy,
    /// Null for the full library. For an existing thread the daemon resolves the actual target.
    pub target: Option<MemoryTarget>,
    pub entries: Vec<MemoryEntry>,
    /// Versions already supplied to this particular native session.
    pub delivered: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum MemoryEdit {
    Add {
        scope: MemoryScope,
        text: String,
    },
    Edit {
        version: String,
        scope: MemoryScope,
        text: String,
    },
    Forget {
        version: String,
    },
    Accept {
        version: String,
    },
    Propose {
        scope: MemoryScope,
        skill: MemorySkill,
        source: Option<String>,
        previous: Option<String>,
    },
    Policy {
        policy: MemoryPolicy,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryRevision {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub skill: Option<MemorySkill>,
    #[ts(type = "number")]
    pub at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MemoryVersion {
    pub version: String,
}

/// Portable, plain instructions. Never installs a plugin or grants tools. The daemon
/// always marks a new version pending, even if a client supplies pending=false.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MemorySkill {
    pub name: String,
    pub trigger: String,
    pub steps: String,
    pub verify: String,
    pub pending: bool,
}

/// Only interactive owner messages opt in. Scheduled, delegated and imported messages never do.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryTurn {
    pub target: MemoryTarget,
    /// Allowlist of the versions shown in the composer. Never add new ones at dispatch time.
    pub include: Vec<String>,
    /// The daemon reads the current file again. Text from the preview never goes on trust.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub references: Option<Vec<crate::CodeReference>>,
    /// Exact note versions chosen for this message. No automatic recall.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub notes: Option<Vec<String>>,
    pub learn: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MemoryChanged {
    /// Present only for a newly learned preference, so the owner can undo exactly that write.
    pub learned: Option<MemoryEntry>,
}
