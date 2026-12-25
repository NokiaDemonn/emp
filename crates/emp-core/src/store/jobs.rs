//! Mutations run under the store lock. Match both ids, never "whatever is running now".
use super::Store;
use crate::now_ms;
use anyhow::{Context, Result, ensure};
use emp_protocol::{AgentJob, JobAttempt, JobStage, JobStep};
use rusqlite::{OptionalExtension, params};

fn note(a: &mut JobAttempt, stage: JobStage, summary: &str) {
    if a.stage == stage && a.steps.last().is_some_and(|s| s.summary == summary) {
        return;
    }
    a.stage = stage;
    a.steps.push(JobStep {
        at: now_ms(),
        summary: summary.chars().take(180).collect(),
    });
    if a.steps.len() > 40 {
        a.steps.remove(1);
    }
}

impl Store {
    pub fn agent_job(&self, id: &str) -> Result<AgentJob> {
        let json: String = self
            .conn
            .query_row("SELECT payload FROM agent_jobs WHERE id=?1", [id], |row| row.get(0))
            .optional()?
            .context("That assignment no longer exists.")?;
        Ok(serde_json::from_str(&json)?)
    }

    pub fn agent_jobs(&self) -> Result<Vec<AgentJob>> {
        let mut stmt = self.conn.prepare(
            "SELECT payload FROM agent_jobs WHERE active<>0 OR id IN
            (SELECT id FROM agent_jobs ORDER BY created_at DESC,rowid DESC LIMIT 80) ORDER BY created_at DESC,rowid DESC",
        )?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .map(|r| Ok(serde_json::from_str(&r?)?))
            .collect()
    }

    pub fn create_job(&self, job: &AgentJob) -> Result<()> {
        self.conn.execute(
            "INSERT INTO agent_jobs (id, created_at, active, payload) VALUES(?1,?2,1,?3)",
            params![job.id, job.created_at, serde_json::to_string(job)?],
        )?;
        Ok(())
    }

    fn save_job(&self, job: &AgentJob) -> Result<()> {
        // Running work and unresolved decisions remain visible outside the recent window.
        let active = if job.attempts.iter().any(|a| a.stage.active()) {
            1
        } else if !job.reviewed
            && job.chosen.is_none()
            && (job.brief.is_some()
                || job
                    .attempts
                    .last()
                    .is_some_and(|a| matches!(a.stage, JobStage::Failed | JobStage::Interrupted)))
        {
            2
        } else {
            0
        };
        self.conn.execute(
            "UPDATE agent_jobs SET active=?2,payload=?3 WHERE id=?1",
            params![job.id, active, serde_json::to_string(job)?],
        )?;
        Ok(())
    }

    pub fn job_event(&self, job: &str, attempt: &str, stage: JobStage, summary: &str) -> Result<()> {
        let mut record = self.agent_job(job)?;
        let a = record
            .attempts
            .iter_mut()
            .find(|a| a.id == attempt)
            .context("Unknown attempt.")?;
        if !a.stage.active() {
            return Ok(());
        }
        note(a, stage, summary);
        self.save_job(&record)
    }

    pub fn bind_job_thread(&self, job: &str, attempt: &str, thread: &str) -> Result<()> {
        let mut record = self.agent_job(job)?;
        let a = record
            .attempts
            .iter_mut()
            .find(|a| a.id == attempt)
            .context("Unknown attempt.")?;
        ensure!(
            a.thread_id.as_deref().is_none_or(|id| id == thread),
            "This attempt has its own chat."
        );
        a.thread_id = Some(thread.into());
        if let Some(owner) = &record.coordinator_id {
            self.set_thread_assigned_by(thread, owner)?;
        }
        self.save_job(&record)
    }

    pub fn retry_job(&self, job: &str, previous: &str, mut next: JobAttempt) -> Result<AgentJob> {
        let mut record = self.agent_job(job)?;
        ensure!(record.chosen.is_none(), "A version was already chosen.");
        ensure!(
            record.attempts.len() < 24,
            "This assignment has reached its retry limit. Start a new one."
        );
        let prior = record
            .attempts
            .iter()
            .find(|a| a.id == previous)
            .context("Unknown attempt.")?;
        ensure!(!prior.stage.active(), "Wait for this agent to finish or stop the chat first.");
        ensure!(
            !record
                .attempts
                .iter()
                .any(|a| (a.slot == prior.slot && a.number > prior.number) || a.id == next.id),
            "This attempt has already been retried."
        );
        next.slot = prior.slot;
        next.number = prior.number + 1;
        record.attempts.push(next);
        record.reviewed = false;
        self.save_job(&record)?;
        Ok(record)
    }

    pub fn review_job(&self, job: &str, latest: &str) -> Result<AgentJob> {
        let mut record = self.agent_job(job)?;
        ensure!(
            record.attempts.last().is_some_and(|a| a.id == latest) && !record.attempts.iter().any(|a| a.stage.active()),
            "There is still a newer or unfinished attempt."
        );
        record.reviewed = true;
        self.save_job(&record)?;
        Ok(record)
    }

    pub fn choose_job(&self, job: &str, attempt: &str) -> Result<AgentJob> {
        let mut record = self.agent_job(job)?;
        ensure!(record.brief.is_some(), "Only comparisons have two versions.");
        ensure!(
            record.chosen.as_deref().is_none_or(|id| id == attempt),
            "A version was already chosen."
        );
        ensure!(
            record.attempts.iter().all(|a| !a.stage.active()),
            "Wait for both agents to finish."
        );
        let a = record.attempts.iter().find(|a| a.id == attempt).context("Unknown attempt.")?;
        ensure!(
            a.stage == JobStage::Replied
                && a.thread_id.is_some()
                && record.attempts.iter().all(|b| b.slot != a.slot || b.number <= a.number),
            "Choose a current, completed attempt."
        );
        record.chosen = Some(attempt.into());
        record.reviewed = true;
        self.save_job(&record)?;
        Ok(record)
    }

    /// Only run after acquiring the server socket. Never replay work or answers.
    pub fn interrupt_jobs(&self) -> Result<()> {
        let mut query = self.conn.prepare("SELECT payload FROM agent_jobs WHERE active=1")?;
        let jobs: Vec<String> = query.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        drop(query);
        for json in jobs {
            let mut job: AgentJob = serde_json::from_str(&json)?;
            for a in &mut job.attempts {
                if a.stage.active() {
                    note(
                        a,
                        JobStage::Interrupted,
                        "Service restarted. Check the chat before trying again.",
                    );
                }
            }
            self.save_job(&job)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn first(id: &str) -> JobAttempt {
        JobAttempt {
            id: id.into(),
            slot: 0,
            number: 1,
            agent_id: "a".into(),
            agent_name: "Codex".into(),
            thread_id: None,
            stage: JobStage::Preparing,
            preview_port: None,
            steps: vec![],
        }
    }

    #[test]
    fn restart_preserves_approval_and_blocker_without_resending_or_completing_a_retry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        {
            let store = Store::open(&path).unwrap();
            let mut b = first("b");
            b.slot = 1;
            store
                .create_job(&AgentJob {
                    id: "test".into(),
                    coordinator_id: None,
                    cwd: None,
                    project_id: None,
                    title: "Compare".into(),
                    brief: Some("One task".into()),
                    revision: None,
                    chosen: None,
                    reviewed: false,
                    created_at: now_ms(),
                    attempts: vec![first("a"), b],
                })
                .unwrap();
            store.job_event("test", "a", JobStage::Running, "Approved").unwrap();
            store.job_event("test", "a", JobStage::Blocked, "Question").unwrap();
            store.job_event("test", "b", JobStage::Replied, "Done").unwrap();
            assert!(store.retry_job("test", "a", first("c")).is_err());
        }
        let store = Store::open(&path).unwrap();
        store.interrupt_jobs().unwrap();
        let job = store.agent_jobs().unwrap().pop().unwrap();
        assert_eq!(job.attempts[0].steps[0].summary, "Approved");
        assert_eq!(job.attempts[0].steps[1].summary, "Question");
        assert_eq!(job.attempts[0].stage, JobStage::Interrupted);
        assert_eq!(job.attempts[1].stage, JobStage::Replied);
        store.bind_job_thread("test", "b", "tb").unwrap();
        store.retry_job("test", "a", first("c")).unwrap();
        assert!(store.retry_job("test", "a", first("d")).is_err());
        store.job_event("test", "a", JobStage::Replied, "Late answer").unwrap();
        let record = store.agent_job("test").unwrap();
        assert_eq!(record.attempts[0].stage, JobStage::Interrupted);
        assert_eq!(record.attempts[2].stage, JobStage::Preparing);
        assert_eq!(record.attempts[2].number, 2);
        assert!(store.choose_job("test", "b").is_err());
        store.job_event("test", "c", JobStage::Failed, "No reply").unwrap();
        assert!(store.choose_job("test", "a").is_err());
        store.choose_job("test", "b").unwrap();
        assert!(store.retry_job("test", "c", first("d")).is_err());
    }
}
