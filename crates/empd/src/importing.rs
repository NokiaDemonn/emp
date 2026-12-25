//! Runs importers and applies their output to the store.

use std::time::Instant;

use anyhow::Result;
use emp_core::UpsertOutcome;
use emp_import::ScanCtx;
use emp_protocol::{
    ImportProgress, ImportReport, ImportSourceKind, ImportSourceReport, RpcNotification, notifications,
};

use crate::state::State;

/// A fresh workspace must wait for a choice in setup or Sources. Older workspaces
/// continue refreshing sources they have already successfully indexed.
fn previous_sources(store: &emp_core::Store) -> Result<Vec<ImportSourceKind>> {
    let mut kinds = Vec::new();
    for kind in ImportSourceKind::ALL {
        if store.last_import_at(kind)?.is_some() {
            kinds.push(kind);
        }
    }
    Ok(kinds)
}

pub async fn startup(state: &State) -> Result<ImportReport> {
    let kinds = state.with_store(|s| previous_sources(s)).await?;
    if kinds.is_empty() {
        return Ok(ImportReport { sources: Vec::new() }); // run(&[]) means ALL
    }
    run(state, &kinds).await
}

/// Before a source has been enabled, index only this chat. Do not record a successful
/// history import or import other agents just because the user spoke to Suki.
pub async fn sync_session(state: &State, kind: ImportSourceKind, key: String) -> Result<()> {
    if state.with_store(move |s| s.last_import_at(kind)).await?.is_some() {
        run(state, &[kind]).await?;
        return Ok(());
    }
    let _guard = state.import_lock.lock().await;
    let threads = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut ctx = ScanCtx::session(key);
        emp_import::by_kind(kind).scan(&mut ctx)?;
        Ok(ctx.threads)
    })
    .await??;
    state.with_store(move |s| s.apply_import(&threads, &[])).await?;
    Ok(())
}

/// Imports `kinds` (all sources when empty), one source at a time. A failing source is
/// reported and doesn't stop the others. Concurrent calls wait for the running import.
pub async fn run(state: &State, kinds: &[ImportSourceKind]) -> Result<ImportReport> {
    let _guard = state.import_lock.lock().await;
    let kinds: Vec<ImportSourceKind> =
        if kinds.is_empty() { ImportSourceKind::ALL.to_vec() } else { kinds.to_vec() };

    let mut sources = Vec::new();
    for kind in kinds {
        let started = Instant::now();
        progress(state, kind, "scanning");
        let outcome = run_one(state, kind).await;
        let report = match outcome {
            Ok(stats) => {
                progress(
                    state,
                    kind,
                    &format!(
                        "{} threads ({} new, {} updated), {} agents",
                        stats.threads_seen, stats.threads_added, stats.threads_updated, stats.agents_seen
                    ),
                );
                ImportSourceReport { source: kind, stats, error: None, duration_ms: started.elapsed().as_millis() as i64 }
            }
            Err(e) => {
                tracing::warn!(source = kind.as_str(), "import failed: {e:#}");
                progress(state, kind, &format!("failed: {e:#}"));
                ImportSourceReport {
                    source: kind,
                    stats: Default::default(),
                    error: Some(format!("{e:#}")),
                    duration_ms: started.elapsed().as_millis() as i64,
                }
            }
        };
        sources.push(report);
    }
    let report = ImportReport { sources };
    state.notify(RpcNotification::new(notifications::IMPORT_FINISHED, &report));
    Ok(report)
}

async fn run_one(state: &State, kind: ImportSourceKind) -> Result<emp_protocol::ImportStats> {
    let importer = emp_import::by_kind(kind);
    if !importer.found() {
        return Ok(Default::default());
    }
    let (known, run_id) = state
        .with_store(move |s| Ok((s.fingerprints(kind)?, s.begin_import_run(kind)?)))
        .await?;

    let notify_state = state.clone();
    let scanned = tokio::task::spawn_blocking(move || -> Result<ScanCtx> {
        let mut ctx = ScanCtx::new(known).with_progress(move |msg| progress(&notify_state, kind, msg));
        importer.scan(&mut ctx)?;
        Ok(ctx)
    })
    .await?;

    let mut ctx = match scanned {
        Ok(ctx) => ctx,
        Err(e) => {
            let msg = format!("{e:#}");
            state.with_store(move |s| s.finish_import_run(run_id, "{}", Some(&msg))).await?;
            return Err(e);
        }
    };

    let threads = std::mem::take(&mut ctx.threads);
    let agents = std::mem::take(&mut ctx.agents);
    let outcomes = state.with_store(move |s| s.apply_import(&threads, &agents)).await?;
    for o in outcomes {
        match o {
            UpsertOutcome::Added => ctx.stats.threads_added += 1,
            UpsertOutcome::Updated => ctx.stats.threads_updated += 1,
            UpsertOutcome::Unchanged => ctx.stats.threads_unchanged += 1,
        }
    }
    let stats = ctx.stats;
    let stats_json = serde_json::to_string(&stats)?;
    state.with_store(move |s| s.finish_import_run(run_id, &stats_json, None)).await?;
    Ok(stats)
}

fn progress(state: &State, source: ImportSourceKind, message: &str) {
    state.notify(RpcNotification::new(
        notifications::IMPORT_PROGRESS,
        ImportProgress { source, message: message.to_string() },
    ));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_only_refreshes_successful_history_imports() {
        let store = emp_core::Store::open_in_memory().unwrap();
        assert!(previous_sources(&store).unwrap().is_empty());
        let failed = store.begin_import_run(ImportSourceKind::Pi).unwrap();
        store.finish_import_run(failed, "{}", Some("failed")).unwrap();
        store.begin_import_run(ImportSourceKind::Claude).unwrap();
        let done = store.begin_import_run(ImportSourceKind::Codex).unwrap();
        store.finish_import_run(done, "{}", None).unwrap();
        assert_eq!(previous_sources(&store).unwrap(), [ImportSourceKind::Codex]);
    }
}
