//! Durable, local records for coordinator assignments and owner-requested comparisons.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum JobStage {
    Preparing,
    Running,
    Blocked,
    Replied,
    Failed,
    Stopped,
    Interrupted,
}

impl JobStage {
    pub fn active(self) -> bool {
        matches!(self, Self::Preparing | Self::Running | Self::Blocked)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct JobStep {
    #[ts(type = "number")]
    pub at: i64,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct JobAttempt {
    pub id: String,
    pub slot: u8,
    pub number: u32,
    pub agent_id: String,
    pub agent_name: String,
    pub thread_id: Option<String>,
    pub stage: JobStage,
    pub preview_port: Option<u16>,
    pub steps: Vec<JobStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AgentJob {
    pub id: String,
    pub coordinator_id: Option<String>,
    /// Working folder for an explicit retry of a delegated task.
    pub cwd: Option<String>,
    pub project_id: Option<String>,
    pub title: String,
    /// Only the owner-confirmed comparison keeps its reusable brief.
    pub brief: Option<String>,
    pub revision: Option<String>,
    pub chosen: Option<String>,
    #[serde(default)]
    pub reviewed: bool,
    #[ts(type = "number")]
    pub created_at: i64,
    pub attempts: Vec<JobAttempt>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ComparisonPlan {
    pub project_id: String,
    pub revision: String,
    pub dirty: Vec<String>,
    pub more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CompareParams {
    pub project_id: String,
    /// None creates separate, empty draft folders without copying project files.
    pub revision: Option<String>,
    pub brief: String,
    pub agents: [String; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AttemptParams {
    pub job_id: String,
    pub attempt_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RetryParams {
    pub job_id: String,
    pub attempt_id: String,
    pub agent_id: String,
    pub brief: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct JobPreview {
    pub folder: String,
    pub summary: String,
    pub patch: String,
    pub limited: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct PlanParams {
    pub project_id: String,
}
