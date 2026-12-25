//! Evidence from native driver events. Never treat an assistant's claim as a passed check.
//! Only small summaries survive a turn. The user's text, commands and their output don't.

use crate::{code, drivers::Msg, state::State};
use anyhow::Result;
use emp_protocol::{CheckState, CodeReference, Freshness, RunCheck, TranscriptItem, TurnReport};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

pub const CONTEXT_LIMIT: usize = 64 * 1024;
pub const DISPATCH_LIMIT: usize = 8;
#[derive(Clone, Default)]
pub struct Start {
    pub project: Option<String>,
    pub root: Option<PathBuf>,
    pub added: usize,
    pub preferences: usize,
    pub references: Vec<CodeReference>,
    pub baseline: Option<Arc<code::Snapshot>>,
}

impl Start {
    pub async fn capture(&mut self) {
        let Some(path) = self.root.clone() else { return };
        // Keep large or slow projects from delaying an ordinary question.
        let scan = tokio::task::spawn_blocking(move || code::snapshot(&path));
        self.baseline = tokio::time::timeout(std::time::Duration::from_millis(400), scan)
            .await
            .ok()
            .and_then(|v| v.ok())
            .flatten()
            .map(Arc::new);
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Evidence {
    report: TurnReport,
    project: Option<String>,
    stamps: Vec<Option<String>>,
    #[serde(skip)]
    before: Option<(PathBuf, Arc<code::Snapshot>)>,
}

struct Call {
    label: Option<String>,
    stamp: Option<String>,
    fingerprint: [u8; 32],
}

pub struct Tracker {
    pub root: Option<PathBuf>,
    evidence: Evidence,
    calls: HashMap<String, Call>,
    previous: Option<[u8; 32]>,
    failures: u32,
    dispatched: Vec<[u8; 32]>,
}

fn command(input: &str) -> Option<String> {
    let command = if input.trim_start().starts_with('{') {
        let json: serde_json::Value = serde_json::from_str(input).ok()?;
        json.get("command").or_else(|| json.get("cmd"))?.as_str()?.to_string()
    } else {
        input.to_owned()
    };
    let line = command.trim();
    let line = ["/bin/zsh -lc ", "/bin/bash -lc ", "bash -lc ", "zsh -lc ", "sh -c "]
        .iter()
        .find_map(|prefix| line.strip_prefix(prefix))
        .unwrap_or(line)
        .trim_matches(['\'', '"']);
    if line.len() > 500 || line.contains([';', '|', '&', '\n', '>', '<', '$', '\u{0060}', '(', ')']) {
        return None;
    }
    let words: Vec<_> = line.split_whitespace().collect();
    if words.iter().any(|w| {
        matches!(
            *w,
            "-h" | "-V"
                | "--version"
                | "--help"
                | "--no-run"
                | "--list"
                | "--listTests"
                | "--collect-only"
                | "--showConfig"
                | "--printConfig"
                | "--dry-run"
                | "--if-present"
                | "--passWithNoTests"
                | "--only-version"
                | "--watch"
                | "--watchAll"
                | "--init"
                | "--fix"
        )
    }) {
        return None;
    }
    let task = |s: &str| {
        matches!(
            s,
            "test" | "check" | "lint" | "typecheck" | "test:unit" | "test:e2e" | "test:integration"
        )
    };
    match words.as_slice() {
        [tool @ ("npm" | "pnpm" | "yarn" | "bun"), "run", sub, ..] if task(sub) => Some(format!("{tool} run {sub}")),
        [tool @ ("npm" | "pnpm" | "yarn" | "bun"), sub, ..] if task(sub) => Some(format!("{tool} {sub}")),
        ["cargo", sub @ ("test" | "check" | "clippy"), ..] => Some(format!("cargo {sub}")),
        ["go", "test", ..] => Some("go test".into()),
        ["swift", "test", ..] => Some("swift test".into()),
        ["python" | "python3", "-m", sub @ ("pytest" | "unittest"), ..] => Some(format!("python -m {sub}")),
        ["npx", sub @ ("vitest" | "jest" | "tsc" | "eslint"), ..] => Some(format!("npx {sub}")),
        [sub @ ("pytest" | "vitest" | "jest" | "tsc" | "eslint"), ..] => Some(sub.to_string()),
        _ => None,
    }
}

fn check_label(name: &str, input: &str) -> Option<String> {
    if matches!(
        name.to_ascii_lowercase().as_str(),
        "shell" | "bash" | "exec_command" | "terminal" | "run_command" | "execute_command" | "run_shell_command"
    ) {
        command(input)
    } else {
        None
    }
}

fn result(failed: bool, output: &str) -> CheckState {
    let lower = output.to_ascii_lowercase();
    if [
        "timed out",
        "aborted",
        "invalid command",
        "no tests found",
        "no tests ran",
        "no tests collected",
        "not found",
        "cancelled",
        "canceled",
        "interrupted",
        "running with session id",
    ]
    .iter()
    .any(|s| lower.contains(s))
    {
        return CheckState::Unknown;
    }
    let words = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let positive = |s: &str| s.parse::<u64>().is_ok_and(|n| n > 0);
    if failed
        || [
            "test result: failed",
            "error ts",
            "failed to compile",
            "npm error code",
            "error: could not compile",
            "traceback (most recent call last)",
            "permission denied",
        ]
        .iter()
        .any(|s| lower.contains(s))
        || words
            .windows(2)
            .any(|w| positive(w[0]) && matches!(w[1], "failed" | "failures" | "errors"))
        || words
            .windows(3)
            .any(|w| positive(w[0]) && matches!(w[1], "tests" | "test") && w[2] == "failed")
        || words.windows(3).any(|w| w[0] == "exit" && w[1] == "code" && positive(w[2]))
        || lower
            .lines()
            .any(|l| matches!(l.split_whitespace().next(), Some("fail" | "failed")))
    {
        return CheckState::Failed;
    }
    if lower.trim().is_empty()
        || lower.contains("usage: ")
        || lower.contains("tests failed") && !lower.contains("0 tests failed")
        || (lower.contains("0 passed") && !words.windows(2).any(|w| positive(w[0]) && w[1] == "passed"))
    {
        return CheckState::Unknown;
    }
    // A completed tool call can describe a background process, an empty run or a
    // partial log. Only call it a pass if the captured output confirms success.
    let explicit = words.windows(3).any(|w| w == ["exit", "code", "0"])
        || words
            .windows(2)
            .any(|w| positive(w[0]) && (w[1] == "passed" || w[1] == "passing"))
        || words
            .windows(3)
            .any(|w| positive(w[0]) && w[1] == "tests" && w[2] == "passed")
        || lower.contains("100% tests passed")
        || lower.contains("found 0 errors")
        || lower.contains("all checks passed")
        || lower.contains("no lint warnings or errors")
        || lower.lines().any(|line| {
            let line = line.trim();
            line.starts_with("finished ") && line.contains(" profile ") && line.contains(" target")
                || line.starts_with("ok\t") && !line.contains("[no test files]")
                || line == "ok" && lower.contains("ran ") && !lower.contains("ran 0 tests")
        });
    if explicit && !lower.trim_end().ends_with('…') {
        CheckState::Passed
    } else {
        CheckState::Unknown
    }
}

impl Tracker {
    pub fn begin(msg: &Msg, start: Start) -> Self {
        Self {
            root: start.root.clone(),
            evidence: Evidence {
                report: TurnReport {
                    id: ulid::Ulid::new().to_string(),
                    at: emp_core::now_ms(),
                    input_bytes: msg.text.len().saturating_sub(start.added) as u32,
                    context_bytes: start.added as u32,
                    context_limit: CONTEXT_LIMIT as u32,
                    attachments: msg
                        .text
                        .lines()
                        .filter(|s| s.starts_with("[Attached: "))
                        .count()
                        .max(msg.images.len()) as u32,
                    preferences: start.preferences as u32,
                    references: start.references,
                    checks: vec![],
                    changes: None,
                    repeated_failures: 0,
                    stopped: false,
                    failed: false,
                    dispatches: None,
                    dispatch_limit: None,
                },
                project: start.project,
                stamps: vec![],
                before: start.root.zip(start.baseline),
            },
            calls: HashMap::new(),
            previous: None,
            failures: 0,
            dispatched: vec![],
        }
    }

    /// One allowance per actual turn. A steer cannot reset it. Reserve immediately
    /// before dispatch so a transport error cannot replay a possible write.
    pub fn reserve_dispatch(&mut self, destination: &serde_json::Value) -> Result<(), String> {
        let key: [u8; 32] = Sha256::digest(destination.to_string().as_bytes()).into();
        if self.dispatched.contains(&key) {
            return Err("Already requested in this turn. Inspect the worker and its history before any follow-up.".into());
        }
        if self.dispatched.len() >= DISPATCH_LIMIT {
            return Err(format!(
                "Reached this turn’s {DISPATCH_LIMIT} worker messages. Report the results so far and wait for the owner."
            ));
        }
        self.dispatched.push(key);
        self.evidence.report.dispatches = Some(self.dispatched.len() as u32);
        self.evidence.report.dispatch_limit = Some(DISPATCH_LIMIT as u32);
        Ok(())
    }

    pub fn remaining(&self) -> usize {
        CONTEXT_LIMIT.saturating_sub(self.evidence.report.context_bytes as usize)
    }

    pub fn add_steer(&mut self, input_bytes: usize, attached: usize, start: &Start) {
        let report = &mut self.evidence.report;
        report.input_bytes = report.input_bytes.saturating_add(input_bytes as u32);
        report.context_bytes += start.added as u32;
        report.preferences = report.preferences.saturating_add(start.preferences as u32);
        report.attachments = report.attachments.saturating_add(attached as u32);
        for r in &start.references {
            if report.references.len() < 24
                && !report
                    .references
                    .iter()
                    .any(|e| e.path == r.path && e.line == r.line && e.revision == r.revision)
            {
                report.references.push(r.clone());
            }
        }
        self.failures = 0;
    }

    pub fn check_root(&self, item: &TranscriptItem) -> Option<PathBuf> {
        if let TranscriptItem::ToolCall {
            name,
            input,
            call_id: Some(_),
            ..
        } = item
            && self.evidence.report.checks.len() < 16
            && check_label(name, input).is_some()
        {
            return self.root.clone();
        }
        None
    }

    /// Stop only a consecutive, identical series. Do not synthesize a successful tool result
    /// and never resubmit the failed action. Everything beyond EMP's driver is opaque.
    pub fn observe(&mut self, item: &TranscriptItem, stamp: Option<String>) -> bool {
        match item {
            TranscriptItem::ToolCall {
                name,
                input,
                call_id: Some(id),
                ..
            } => {
                let mut hash = Sha256::new();
                hash.update(name.as_bytes());
                hash.update([0]);
                hash.update(input.as_bytes());
                if self.calls.len() < 128 {
                    self.calls.insert(
                        id.clone(),
                        Call {
                            label: check_label(name, input),
                            stamp,
                            fingerprint: hash.finalize().into(),
                        },
                    );
                }
            }
            TranscriptItem::ToolResult {
                call_id: Some(id),
                output,
                is_error,
                ..
            } => {
                let Some(call) = self.calls.remove(id) else {
                    self.failures = 0;
                    return false;
                };
                if let Some(label) = call.label
                    && self.evidence.report.checks.len() < 16
                {
                    self.evidence.report.checks.push(RunCheck {
                        label,
                        result: result(*is_error, output),
                        freshness: Freshness::Unknown,
                    });
                    self.evidence.stamps.push(call.stamp);
                }
                if *is_error && !output.trim().is_empty() && !output.ends_with('…') {
                    let mut hash = Sha256::new();
                    hash.update(call.fingerprint);
                    hash.update(output.as_bytes());
                    let signature = hash.finalize().into();
                    self.failures = if self.previous == Some(signature) {
                        self.failures.saturating_add(1)
                    } else {
                        1
                    };
                    self.previous = Some(signature);
                    self.evidence.report.repeated_failures = self.evidence.report.repeated_failures.max(self.failures);
                    return self.failures == 3;
                }
                self.failures = 0;
            }
            TranscriptItem::ToolResult { .. } | TranscriptItem::User { .. } => self.failures = 0,
            _ => {}
        }
        false
    }
    pub fn finish(mut self, stopped: bool, failed: bool) -> Evidence {
        self.evidence.report.stopped = stopped;
        self.evidence.report.failed = failed;
        for call in self.calls.into_values() {
            if let Some(label) = call.label
                && self.evidence.report.checks.len() < 16
            {
                self.evidence.report.checks.push(RunCheck {
                    label,
                    result: CheckState::Unknown,
                    freshness: Freshness::Unknown,
                });
                self.evidence.stamps.push(None);
            }
        }
        self.evidence
    }
}

impl Evidence {
    fn display(mut self, root: Option<&str>, current: Option<&str>) -> TurnReport {
        for (check, before) in self.report.checks.iter_mut().zip(&self.stamps) {
            check.freshness = match (before.as_deref(), current) {
                (Some(_), _) if self.project.as_deref() != root => Freshness::Stale,
                (Some(a), Some(b)) if a == b => Freshness::Current,
                (Some(_), Some(_)) => Freshness::Stale,
                _ => Freshness::Unknown,
            };
        }
        self.report
    }

    pub async fn capture_changes(&mut self) {
        let Some((path, before)) = self.before.take() else {
            return;
        };
        self.report.changes = tokio::task::spawn_blocking(move || {
            let after = code::snapshot(&path)?;
            Some(code::changes(&before, &after))
        })
        .await
        .ok()
        .flatten();
    }

    pub async fn save(self, state: &State, id: String) {
        let result = state
            .with_store(move |s| s.save_work_report(&id, &self.report.id, &serde_json::to_string(&self)?))
            .await;
        if result.is_err() {
            tracing::warn!("EMP could not save the check summary");
        }
    }
}

pub async fn stamp(path: Option<PathBuf>) -> Option<String> {
    let root = path?;
    tokio::task::spawn_blocking(move || code::fingerprint(&root))
        .await
        .ok()
        .flatten()
}

pub async fn recent(state: &State, thread: String) -> Result<Vec<TurnReport>> {
    let data = state.data_dir.clone();
    let (reports, project, root) = state
        .with_store(move |s| {
            let rows = s.work_reports(&thread)?;
            let reports: Vec<_> = rows
                .into_iter()
                .filter_map(|row| serde_json::from_str::<Evidence>(&row).ok())
                .collect();
            let project = s.memory_target(&thread)?.project_id;
            let root = project
                .as_deref()
                .and_then(|id| code::verified_root(s, id))
                .or_else(|| crate::comparison::thread_folder(s, &data, &thread));
            Ok((reports, project, root))
        })
        .await?;
    let current = if reports.iter().any(|r| r.stamps.iter().any(Option::is_some)) {
        stamp(root).await
    } else {
        None
    };
    Ok(reports
        .into_iter()
        .map(|r| r.display(project.as_deref(), current.as_deref()))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, input: &str) -> TranscriptItem {
        TranscriptItem::ToolCall {
            name: "Bash".into(),
            input: input.into(),
            call_id: Some(id.into()),
            ts: None,
        }
    }
    fn response(id: &str, is_error: bool, output: &str) -> TranscriptItem {
        TranscriptItem::ToolResult {
            call_id: Some(id.into()),
            output: output.into(),
            is_error,
            ts: None,
        }
    }

    #[test]
    fn classifies_only_simple_executed_commands() {
        assert_eq!(
            command("/bin/zsh -lc 'cargo test --workspace'").as_deref(),
            Some("cargo test")
        );
        assert_eq!(
            command(r#"{"command":"npm run check -- --color"}"#).as_deref(),
            Some("npm run check")
        );
        for input in [
            "echo npm test",
            "npm test || true",
            "npm test && true",
            "cargo test --no-run",
            "npm run test -- --help",
            "pytest --collect-only",
            "vitest --watch",
            "pnpm test\nls",
            "cargo test 2>/dev/null",
        ] {
            assert!(command(input).is_none(), "{input}");
        }
        assert_eq!(check_label("read", "npm test"), None);
        for output in [
            "",
            "No tests found",
            "usage: pytest",
            "Aborted",
            "0 passed",
            "interrupted",
            "Running with session ID 2",
            "Running 3 tests",
            "7 passed, still running…",
            "Starting test server",
            "Executed",
            "ok\texample/package\t[no test files]",
            "Ran 0 tests in 0.000s\n\nOK",
        ] {
            assert_eq!(result(false, output), CheckState::Unknown, "{output}");
        }
        for output in [
            "1 failed",
            "2 tests failed",
            "FAIL src/tests.ts",
            "Exit code: 1",
            "error TS2345",
        ] {
            assert_eq!(result(false, output), CheckState::Failed, "{output}");
        }
        for output in [
            "Tests: 9 passed",
            "Ran 2 tests in 0.02s\n\nOK",
            "ok\texample/package\t0.04s",
            "Finished \u{0060}dev\u{0060} profile [unoptimized] target(s) in 0.1s",
            "exit code: 0",
        ] {
            assert_eq!(result(false, output), CheckState::Passed, "{output}");
        }
        assert_eq!(result(true, "7 passed"), CheckState::Failed);
        assert_eq!(result(false, "test result: ok. 10 passed; 0 failed"), CheckState::Passed);
        assert_eq!(
            result(false, "100% tests passed, 0 tests failed out of 10"),
            CheckState::Passed
        );
    }

    #[test]
    fn evidence_tracks_freshness_and_unmatched_calls_without_prompt_or_output() {
        let start = Start {
            root: Some("/tmp/stub".into()),
            project: Some("alpha".into()),
            ..Start::default()
        };
        let mut tracker = Tracker::begin(&Msg::from("private prompt"), start);
        let test = call("a", "npm test -- --filter=private");
        assert!(tracker.check_root(&test).is_some());
        tracker.observe(
            &TranscriptItem::Assistant {
                model: None,
                text: "all checks passed".into(),
                ts: None,
            },
            None,
        );
        tracker.observe(&response("unmatched", false, "all checks passed"), None);
        assert!(tracker.evidence.report.checks.is_empty());
        tracker.observe(&test, Some("v1".into()));
        tracker.observe(&response("a", false, "private log: 1 passed"), None);
        tracker.observe(&call("b", "cargo test"), None);
        let summary = tracker.finish(false, false);
        assert!(!serde_json::to_string(&summary).unwrap().contains("private"));
        for (project, stamp, expected) in [
            ("alpha", Some("v1"), Freshness::Current),
            ("alpha", Some("v2"), Freshness::Stale),
            ("beta", Some("v1"), Freshness::Stale),
            ("alpha", None, Freshness::Unknown),
        ] {
            let view = summary.clone().display(Some(project), stamp);
            assert_eq!(view.checks.len(), 2);
            assert_eq!(view.checks[0].result, CheckState::Passed);
            assert_eq!(view.checks[0].freshness, expected);
            assert_eq!(view.checks[1].result, CheckState::Unknown);
            assert_eq!(view.checks[1].freshness, Freshness::Unknown);
        }
    }

    #[test]
    fn only_consecutive_matching_explicit_failures_trip_the_guard() {
        let mut tracker = Tracker::begin(&"test".into(), Start::default());
        let mut run = |cmd, err, output| {
            tracker.observe(&call("x", cmd), None);
            tracker.observe(&response("x", err, output), None)
        };
        assert!(!run("cargo test", true, "failed"));
        assert!(!run("cargo test", true, "failed"));
        assert!(!run("cargo test", false, "passed"));
        assert!(!run("cargo test", true, "failed"));
        assert!(!run("cargo test", true, "failed"));
        assert!(!run("cargo check", true, "failed"));
        assert!(!run("cargo check", true, "different"));
        assert!(!run("cargo check", true, "different"));
        assert!(run("cargo check", true, "different"));
        assert!(!run("cargo check", true, "different"));
    }

    #[test]
    fn steering_and_delegation_share_a_turn_and_only_distinct_sends_consume_slots() {
        let mut tracker = Tracker::begin(
            &"hello".into(),
            Start {
                added: 3,
                ..Start::default()
            },
        );
        for i in 0..DISPATCH_LIMIT {
            let job = if i % 2 == 0 {
                serde_json::json!({"agentId": "a", "text": i})
            } else {
                serde_json::json!({"threadId": "t", "text": i})
            };
            tracker.reserve_dispatch(&job).unwrap();
            assert!(tracker.reserve_dispatch(&job).is_err());
            tracker.add_steer(
                2,
                0,
                &Start {
                    added: 4,
                    ..Start::default()
                },
            );
        }
        assert_eq!(tracker.remaining(), CONTEXT_LIMIT - 3 - DISPATCH_LIMIT * 4);
        assert!(tracker.reserve_dispatch(&serde_json::json!({"agentId": "next"})).is_err());
        let view = tracker.finish(false, false).display(None, None);
        assert_eq!(view.dispatches, Some(DISPATCH_LIMIT as u32));
        assert_eq!(view.input_bytes, 2 + 2 * DISPATCH_LIMIT as u32);
        assert!(
            Tracker::begin(&"hello".into(), Start::default())
                .reserve_dispatch(&serde_json::json!({"agentId": "next"}))
                .is_ok()
        );
    }
}
