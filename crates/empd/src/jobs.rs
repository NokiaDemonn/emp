//! The session owns a ticket for exactly one attempt. The agent cannot select its job id,
//! declare a win, reply to its own questions on the owner's behalf, or approve a retry.
use crate::{comparison, drivers, live, state::State};
use anyhow::{Context, Result, ensure};
use emp_protocol::{
    AgentJob, AgentProfile, AttemptParams, CompareParams, JobAttempt, JobPreview, JobStage, JobStep, Question, QuestionKind,
    RetryParams, RpcNotification, Thread, ThreadStartParams, notifications,
};
use std::{net::TcpListener, path::PathBuf};
use ulid::Ulid;

#[derive(Clone)]
pub struct Ticket {
    pub job: String,
    pub attempt: String,
    pub cwd: PathBuf,
    pub comparison: bool,
}

pub fn changed(state: &State) {
    state.notify(RpcNotification::new(notifications::JOBS_CHANGED, ()));
}

pub async fn advance(state: &State, t: &Ticket, stage: JobStage, summary: &str) {
    let (job, attempt, summary) = (t.job.clone(), t.attempt.clone(), summary.to_owned());
    match state.with_store(move |s| s.job_event(&job, &attempt, stage, &summary)).await {
        Ok(()) => changed(state),
        Err(_) => tracing::warn!("Could not update the local assignment log"),
    }
}

fn approval(q: &Question) -> bool {
    q.kind == QuestionKind::Confirm
        || (q.kind == QuestionKind::Select
            && q.options.iter().any(|o| o == "Deny")
            && q.options
                .iter()
                .any(|o| matches!(o.as_str(), "Allow" | "Allow for this turn")))
}

pub fn answer_summary(q: &Question, p: &emp_protocol::ThreadAnswerParams) -> &'static str {
    if p.cancelled == Some(true) {
        return "Dismissed by owner";
    }
    if approval(q) {
        return match (p.value.as_deref(), p.confirmed) {
            (Some("Allow" | "Allow for this turn"), _) | (None, Some(true)) => "Approved by owner",
            (Some("Allow for this session" | "Allow for this chat"), _) => "Approved for this chat by owner",
            (Some("Deny"), _) | (None, Some(false)) => "Declined by owner",
            _ => "Answered by owner",
        };
    }
    "Answered by owner"
}

pub async fn question(state: &State, t: &Ticket, q: &Question) {
    let label = match q.kind {
        QuestionKind::Confirm => "Approval requested",
        QuestionKind::Select if approval(q) => "Approval requested",
        QuestionKind::Select => "Choice requested",
        QuestionKind::Input | QuestionKind::Editor => "Question for you",
    };
    // Never retain option values, prefilled text, the body of a command or the owner's reply.
    let title = q.title.trim();
    let summary = if title.len() <= 100
        && !title.is_empty()
        && !title.chars().any(char::is_control)
        && !emp_core::store::memory::secret(title)
        && !title.contains(['$', '/', '\u{0060}', '\\'])
    {
        format!("{label} · {title}")
    } else {
        label.into()
    };
    advance(state, t, JobStage::Blocked, &summary).await;
}

pub async fn finish(state: &State, t: Ticket, outcome: live::TurnOutcome, aborted: bool, exit: bool) {
    let (stage, label) = if aborted || outcome.stopped {
        (JobStage::Stopped, "Stopped. Check for any partial changes.")
    } else if exit || outcome.error.is_some() {
        (JobStage::Failed, "Agent stopped with an error. Check the chat.")
    } else if outcome.reply.as_ref().is_some_and(|t| !t.trim().is_empty()) {
        (JobStage::Replied, "Agent replied. Review the result and checks.")
    } else {
        (JobStage::Failed, "No final reply received. Inspect changes before retrying.")
    };
    advance(state, &t, stage, label).await;
}

async fn agent(state: &State, id: String) -> Result<AgentProfile> {
    let agent = state
        .with_store(move |s| s.get_agent(&id))
        .await?
        .context("Choose an available agent.")?;
    ensure!(
        !agent.coordinator && drivers::supports(agent.harness),
        "Choose a chat profile for this assignment."
    );
    Ok(agent)
}

fn attempt(profile: &AgentProfile, slot: u8, preview_port: Option<u16>) -> JobAttempt {
    JobAttempt {
        id: Ulid::new().to_string(),
        slot,
        number: 1,
        agent_id: profile.id.clone(),
        agent_name: profile.name.clone(),
        thread_id: None,
        stage: JobStage::Preparing,
        preview_port,
        steps: vec![JobStep {
            at: emp_core::now_ms(),
            summary: "Preparing a new chat".into(),
        }],
    }
}

async fn insert(state: &State, job: &AgentJob) -> Result<()> {
    let item = job.clone();
    state
        .with_store(move |s| {
            if item.brief.is_some() {
                let count = s
                    .agent_jobs()?
                    .iter()
                    .filter(|j| j.brief.is_some())
                    .flat_map(|j| &j.attempts)
                    .filter(|a| a.stage.active())
                    .count();
                ensure!(
                    count + item.attempts.len() <= crate::work::DISPATCH_LIMIT,
                    "Wait for a running comparison to finish."
                );
            }
            s.create_job(&item)
        })
        .await?;
    changed(state);
    Ok(())
}

async fn launch(state: &State, mut p: ThreadStartParams, t: Ticket) -> Result<Thread> {
    p.cwd = Some(t.cwd.to_string_lossy().into_owned());
    advance(state, &t, JobStage::Running, "Starting agent").await;
    match live::start_tracked(state, p, Some(t.clone())).await {
        Ok(thread) => {
            let (job, attempt, id) = (t.job, t.attempt, thread.id.clone());
            if state
                .with_store(move |s| s.bind_job_thread(&job, &attempt, &id))
                .await
                .is_err()
            {
                tracing::warn!("Could not link a running assignment");
            }
            changed(state);
            Ok(thread)
        }
        Err(e) => {
            advance(
                state,
                &t,
                JobStage::Failed,
                "Could not start or confirm the chat. Check the agent before trying again.",
            )
            .await;
            anyhow::bail!("{}", e.message)
        }
    }
}

pub async fn start_worker(state: &State, raw: serde_json::Value, owner: String) -> Result<Thread> {
    let p: ThreadStartParams = serde_json::from_value(raw)?;
    let profile = agent(state, p.agent_id.clone()).await?;
    let project = match p.project_id.clone() {
        Some(id) => Some(
            state
                .with_store(move |s| s.project_root(&id))
                .await?
                .context("Project missing.")?,
        ),
        None => None,
    };
    let cwd = live::resolve_cwd(&[p.cwd.as_deref(), project.as_deref(), profile.cwd.as_deref()]).canonicalize()?;
    if let Some(explicit) = p.cwd.as_deref().or(project.as_deref()) {
        ensure!(
            emp_import::util::expand_home(explicit).canonicalize()? == cwd,
            "Check the requested folder."
        );
    }
    let job = AgentJob {
        id: Ulid::new().to_string(),
        coordinator_id: Some(owner),
        cwd: Some(cwd.display().to_string()),
        project_id: p.project_id.clone(),
        title: format!("Suki · {}", profile.name),
        brief: None,
        revision: None,
        chosen: None,
        reviewed: false,
        created_at: emp_core::now_ms(),
        attempts: vec![attempt(&profile, 0, None)],
    };
    insert(state, &job).await?;
    let t = Ticket {
        job: job.id,
        attempt: job.attempts[0].id.clone(),
        cwd,
        comparison: false,
    };
    launch(state, p, t).await
}

fn check_brief(brief: &str) -> Result<()> {
    ensure!(
        !brief.trim().is_empty() && brief.len() <= 16 * 1024,
        "Enter a brief of up to 16 KiB."
    );
    Ok(())
}

fn run_attempt(state: &State, job: AgentJob, a: JobAttempt, brief: String) {
    let state = state.clone();
    tokio::spawn(async move {
        let mut t = Ticket {
            job: job.id.clone(),
            attempt: a.id.clone(),
            cwd: PathBuf::new(),
            comparison: job.brief.is_some(),
        };
        let folder = if t.comparison {
            comparison::create(&state, &job, &a).await
        } else {
            job.cwd
                .as_deref()
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
                .context("Check the original working folder.")
        };
        match folder {
            Ok(cwd) => t.cwd = cwd,
            Err(e) => {
                advance(&state, &t, JobStage::Failed, &format!("Could not prepare the folder. {e}")).await;
                return;
            }
        }
        let text = if t.comparison {
            let role = if a.slot == 0 {
                "A. Prefer a straightforward solution."
            } else {
                "B. Explore a distinct alternative."
            };
            let output=match a.preview_port{
                Some(port)=>format!("Edit only the worktree in your current directory. Report changes and actual checks. If a preview is requested, use 127.0.0.1:{port} only."),
                None=>"Write the proposed document to DRAFT.md in this empty directory and summarize it in your reply. Use only the supplied brief. Leave all other files alone.".to_owned(),
            };
            format!(
                "{brief}\n\nEMP comparison · version {role} {output} Do not edit the source project, copy secrets, install dependencies, run setup scripts, merge, push or publish. Ask the owner if blocked."
            )
        } else {
            brief
        };
        let p = ThreadStartParams {
            agent_id: a.agent_id,
            text,
            cwd: None,
            project_id: if t.comparison { None } else { job.project_id },
            model: None,
            effort: None,
            context: None,
            memory: None,
            start_id: None,
            attachments: None,
            handoff: None,
        };
        let _ = launch(&state, p, t).await;
    });
}

pub async fn compare(state: &State, p: CompareParams) -> Result<AgentJob> {
    check_brief(&p.brief)?;
    let [first, second] = p.agents;
    let (first, second) = tokio::try_join!(agent(state, first), agent(state, second))?;
    if let Some(hash) = &p.revision {
        let current = comparison::plan(state, p.project_id.clone()).await?;
        ensure!(
            &current.revision == hash,
            "The project revision changed. Refresh the comparison before starting."
        );
    } else {
        let project = p.project_id.clone();
        ensure!(
            state.with_store(move |s| s.project_root(&project)).await?.is_some(),
            "Choose a project for this comparison."
        );
    }
    // Allocate both while both listeners are held. Profiles receive port suggestions, not
    // persistent listeners or automatic server launches.
    let (a, b) = if p.revision.is_some() {
        let a = TcpListener::bind(("127.0.0.1", 0))?;
        let b = TcpListener::bind(("127.0.0.1", 0))?;
        (Some(a.local_addr()?.port()), Some(b.local_addr()?.port()))
    } else {
        (None, None)
    };
    let job = AgentJob {
        id: Ulid::new().to_string(),
        coordinator_id: None,
        project_id: Some(p.project_id),
        cwd: None,
        title: p.brief.trim().lines().next().unwrap_or_default().chars().take(90).collect(),
        brief: Some(p.brief.clone()),
        revision: p.revision,
        chosen: None,
        reviewed: false,
        created_at: emp_core::now_ms(),
        attempts: vec![attempt(&first, 0, a), attempt(&second, 1, b)],
    };
    insert(state, &job).await?;
    for a in &job.attempts {
        run_attempt(state, job.clone(), a.clone(), p.brief.clone());
    }
    Ok(job)
}

pub async fn retry(state: &State, p: RetryParams) -> Result<AgentJob> {
    check_brief(&p.brief)?;
    let profile = agent(state, p.agent_id).await?;
    let record = state
        .with_store(move |s| {
            let job = s.agent_job(&p.job_id)?;
            let mut port = None;
            if job.revision.is_some() {
                let mut candidates = vec![];
                for _ in 0..8 {
                    let candidate = TcpListener::bind(("127.0.0.1", 0))?;
                    let n = candidate.local_addr()?.port();
                    if job.attempts.iter().all(|a| a.preview_port != Some(n)) {
                        port = Some(n);
                        break;
                    }
                    candidates.push(candidate);
                }
                ensure!(port.is_some(), "No preview port is available.");
            }
            s.retry_job(&p.job_id, &p.attempt_id, attempt(&profile, 0, port))
        })
        .await?;
    let next = record.attempts.last().context("Attempt missing.")?.clone();
    changed(state);
    run_attempt(state, record.clone(), next, p.brief);
    Ok(record)
}

pub async fn preview(state: &State, p: AttemptParams) -> Result<JobPreview> {
    let job = state.with_store(move |s| s.agent_job(&p.job_id)).await?;
    let a = job
        .attempts
        .iter()
        .find(|a| a.id == p.attempt_id)
        .context("Unknown attempt.")?
        .clone();
    comparison::preview(state, job, a).await
}

pub async fn choose(state: &State, p: AttemptParams) -> Result<AgentJob> {
    let job = state.with_store(move |s| s.choose_job(&p.job_id, &p.attempt_id)).await?;
    changed(state);
    Ok(job)
}
