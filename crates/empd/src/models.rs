//! `models.list`: what each harness can run, read from the harness itself.
//!
//! - pi: RPC model metadata, with `pi --list-models` as a fallback, cached for 10 minutes.
//! - Codex: `$CODEX_HOME/models_cache.json`, plus documented releases while it catches up.
//! - Claude Code: its streaming SDK model catalogue, plus documented aliases and releases.
//! - Hermes: the profile's `provider_models_cache.json`, as `provider:model` ACP ids, plus
//!   documented releases only on providers already present in that profile's catalogue.
//! - Antigravity: `agy models` (`id<TAB>label` lines), cached for 10 minutes.
//!
//! Context windows come from the same sources where they're listed (pi's table, Codex's
//! cache, Claude's `[1m]` aliases); [`window_for`] fills in the rest for `threads.context`.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::Result;
use emp_protocol::{Harness, ModelOption};
use serde_json::{Value, json};

use crate::doctor;

const PI_CACHE: Duration = Duration::from_secs(600);

// Verified 2026-11-17 against the providers' official model documentation:
// https://developers.openai.com/api/docs/models/gpt-6.2-sol
// https://learn.chatgpt.com/docs/models (Codex defaults to 500K, below the API maximum)
// https://platform.claude.com/docs/en/models/fable-5-2/overview
const SOL_62: &str = "gpt-6.2-sol";
const FABLE_52: &str = "claude-fable-5-2";
const SOL_62_CODEX_WINDOW: u64 = 500_000;
const SOL_62_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra"];
const CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

fn levels(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| (*v).into()).collect()
}

static PI_MODELS: Mutex<Option<(Instant, Vec<ModelOption>)>> = Mutex::new(None);
static CLAUDE_MODELS: Mutex<Option<(Instant, Vec<ModelOption>)>> = Mutex::new(None);
static AGY_MODELS: Mutex<Option<(Instant, Vec<ModelOption>)>> = Mutex::new(None);

pub async fn list(harness: Harness, profile: Option<String>, refresh: bool) -> Result<Vec<ModelOption>> {
    if refresh {
        let cache = match harness {
            Harness::Pi => Some(&PI_MODELS),
            Harness::Claude => Some(&CLAUDE_MODELS),
            Harness::Antigravity => Some(&AGY_MODELS),
            _ => None,
        };
        if let Some(cache) = cache {
            *cache.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }
    let models = match harness {
        Harness::Pi => pi().await?,
        Harness::Codex => codex(),
        Harness::Claude => claude().await,
        Harness::Hermes => hermes(profile.as_deref()),
        Harness::Antigravity => antigravity().await?,
        _ => Vec::new(),
    };
    Ok(without_copilot(models))
}

/// Copilot is disabled in EMP, including its ACP and GitHub-prefixed provider aliases.
pub fn is_copilot_model(model: &str) -> bool {
    is_copilot_provider(model.split(['/', ':']).next().unwrap_or(model))
}

fn is_copilot_provider(provider: &str) -> bool {
    provider.split(|c: char| !c.is_ascii_alphanumeric()).any(|part| part.eq_ignore_ascii_case("copilot"))
}

fn without_copilot(models: Vec<ModelOption>) -> Vec<ModelOption> {
    models.into_iter().filter(|m| !is_copilot_model(&m.id) && !m.group.as_deref().is_some_and(is_copilot_provider)).collect()
}

/// Context window for `model` on `harness`: the harness's own listing first, then what's
/// known about the model family. `None` when unknown.
pub async fn window_for(harness: Harness, model: &str) -> Option<u64> {
    let listed = match harness {
        Harness::Pi | Harness::Codex | Harness::Antigravity => list(harness, None, false).await.unwrap_or_default(),
        Harness::Claude => claude_defaults(),
        _ => Vec::new(),
    };
    let bare = model.rsplit(['/', ':']).next().unwrap_or(model);
    listed
        .iter()
        .find(|m| m.id == model)
        .or_else(|| listed.iter().find(|m| m.id.rsplit(['/', ':']).next() == Some(bare)))
        .and_then(|m| m.context)
        .or_else(|| family_window(bare))
}

/// Windows by family, for harnesses that don't list them.
fn family_window(model: &str) -> Option<u64> {
    let m = model.to_ascii_lowercase();
    if m.contains("[1m]") || m == FABLE_52 || m == "fable" {
        Some(1_000_000)
    } else if m == SOL_62 {
        Some(1_050_000)
    } else if m.starts_with("gemini") {
        Some(1_048_576)
    } else if m.starts_with("claude") || matches!(m.as_str(), "opus" | "sonnet" | "haiku" | "fable") {
        Some(200_000)
    } else if m.starts_with("gpt-oss") {
        Some(131_072)
    } else {
        None
    }
}

async fn antigravity() -> Result<Vec<ModelOption>> {
    if let Some((at, list)) = AGY_MODELS.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && at.elapsed() < PI_CACHE
    {
        return Ok(list.clone());
    }
    let Some(bin) = doctor::which("agy") else { return Ok(Vec::new()) };
    let out = tokio::time::timeout(
        Duration::from_secs(30),
        tokio::process::Command::new(bin).arg("models").stdin(std::process::Stdio::null()).kill_on_drop(true).output(),
    )
    .await??;
    let list = parse_agy(&String::from_utf8_lossy(&out.stdout));
    if !list.is_empty() {
        *AGY_MODELS.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), list.clone()));
    }
    Ok(list)
}

/// `id<TAB>label` lines (after a "Fetching…" line).
pub fn parse_agy(text: &str) -> Vec<ModelOption> {
    text.lines()
        .filter_map(|l| {
            let (id, label) = l.split_once('\t')?;
            let id = id.trim();
            let group = if id.starts_with("gemini") {
                "google"
            } else if id.starts_with("claude") {
                "anthropic"
            } else if id.starts_with("gpt") {
                "openai"
            } else {
                "other"
            };
            Some(ModelOption { id: id.into(), label: label.trim().into(), group: Some(group.into()), context: family_window(id), efforts: None })
        })
        .collect()
}

/// `1M` → 1 000 000, `272K` → 272 000.
fn parse_size(s: &str) -> Option<u64> {
    let s = s.trim();
    let (num, mult) = match s.chars().last()? {
        'M' | 'm' => (&s[..s.len() - 1], 1_000_000.0),
        'K' | 'k' => (&s[..s.len() - 1], 1_000.0),
        _ => (s, 1.0),
    };
    num.parse::<f64>().ok().map(|n| (n * mult) as u64)
}

async fn pi() -> Result<Vec<ModelOption>> {
    if let Some((at, list)) = PI_MODELS.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && at.elapsed() < PI_CACHE
    {
        return Ok(list.clone());
    }
    let Some(bin) = doctor::which("pi") else { return Ok(Vec::new()) };
    let list = match tokio::time::timeout(Duration::from_secs(12), pi_rpc_models()).await {
        Ok(Ok(models)) if !models.is_empty() => models,
        _ => pi_table(bin).await?,
    };
    *PI_MODELS.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), list.clone()));
    Ok(list)
}

async fn pi_rpc_models() -> Result<Vec<ModelOption>> {
    let dir = tempfile::tempdir()?;
    let args = ["--no-session", "--mode", "rpc"].map(String::from);
    let mut proc = crate::drivers::Proc::spawn("pi", &args, dir.path())?;
    proc.send(&json!({"id": "emp-models", "type": "get_available_models"})).await?;
    while let Some(record) = proc.next().await {
        if record["id"] == "emp-models" {
            let mut models = parse_pi_models(&record["data"]["models"]);
            models.sort_by(|a, b| a.id.cmp(&b.id));
            proc.shutdown().await;
            return Ok(models);
        }
    }
    Ok(Vec::new())
}

fn parse_pi_models(rows: &Value) -> Vec<ModelOption> {
    rows.as_array().into_iter().flatten().filter_map(|m| {
        let provider = m["provider"].as_str()?;
        let model = m["id"].as_str()?;
        let efforts = (m["reasoning"] == true).then(|| {
            let map = &m["thinkingLevelMap"];
            let available: Vec<_> = crate::drivers::pi::THINKING_LEVELS.iter().copied().filter(|level| {
                match map.get(*level) {
                    Some(mapped) => !mapped.is_null(),
                    None => !matches!(*level, "xhigh" | "max"),
                }
            }).collect();
            levels(&available)
        });
        Some(ModelOption {
            id: format!("{provider}/{model}"),
            label: model.into(),
            group: Some(provider.into()),
            context: m["contextWindow"].as_u64(),
            efforts: efforts.filter(|e| !e.is_empty()),
        })
    }).collect()
}

async fn pi_table(bin: PathBuf) -> Result<Vec<ModelOption>> {
    let out = tokio::time::timeout(
        Duration::from_secs(20),
        tokio::process::Command::new(bin).arg("--list-models").kill_on_drop(true).output(),
    )
    .await??;
    Ok(parse_pi(&String::from_utf8_lossy(&out.stdout)))
}

/// Rows of `provider  model  context …` after the header line.
pub fn parse_pi(text: &str) -> Vec<ModelOption> {
    text.lines()
        .skip_while(|l| !l.trim_start().starts_with("provider"))
        .skip(1)
        .filter_map(|l| {
            let mut cols = l.split_whitespace();
            let (provider, model) = (cols.next()?, cols.next()?);
            Some(ModelOption {
                id: format!("{provider}/{model}"),
                label: model.to_string(),
                group: Some(provider.to_string()),
                context: cols.next().and_then(parse_size),
                efforts: None,
            })
        })
        .collect()
}

fn codex_cache() -> Value {
    let home = std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| emp_core::paths::home_dir().join(".codex"));
    std::fs::read(home.join("models_cache.json")).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default()
}

fn codex() -> Vec<ModelOption> {
    codex_cached_models(&codex_cache())
}

pub fn codex_default_effort(model: &str) -> Option<String> {
    codex_cache()["models"].as_array().into_iter().flatten()
        .find(|m| m["slug"] == model)
        .and_then(|m| m["default_reasoning_level"].as_str())
        .or_else(|| (model == SOL_62).then_some("low"))
        .map(str::to_owned)
}

fn codex_cached_models(v: &serde_json::Value) -> Vec<ModelOption> {
    let mut models: Vec<_> = v["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let slug = m["slug"].as_str()?;
            (!slug.contains("auto-review")).then(|| ModelOption {
                id: slug.to_string(),
                label: m["display_name"].as_str().unwrap_or(slug).to_string(),
                group: Some("openai".into()),
                context: m["context_window"].as_u64(),
                efforts: m["supported_reasoning_levels"].as_array().map(|levels| {
                    levels.iter().filter_map(|v| v["effort"].as_str().map(str::to_owned)).collect()
                }).or_else(|| (slug == SOL_62).then(|| levels(SOL_62_EFFORTS))),
            })
        })
        .collect();
    // A newly released model can be selected explicitly before Codex refreshes its cache.
    // Keep the harness's metadata when it already knows the model (including custom windows).
    if !models.iter().any(|m| m.id == SOL_62) {
        models.insert(0, ModelOption {
            id: SOL_62.into(), label: "GPT-6.2 Sol".into(), group: Some("openai".into()), context: Some(SOL_62_CODEX_WINDOW),
            efforts: Some(levels(SOL_62_EFFORTS)),
        });
    }
    models
}

async fn claude() -> Vec<ModelOption> {
    if let Some((at, list)) = CLAUDE_MODELS.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && at.elapsed() < PI_CACHE
    {
        return list.clone();
    }
    let mut list = claude_defaults();
    if let Ok(Ok(models)) = tokio::time::timeout(Duration::from_secs(10), claude_rpc_models()).await {
        for model in models {
            if let Some(alias) = list.iter_mut().find(|m| m.id == model.id) {
                alias.efforts.clone_from(&model.efforts);
                let extended = format!("{}[1m]", model.id);
                if let Some(alias) = list.iter_mut().find(|m| m.id == extended) {
                    alias.efforts = model.efforts;
                }
            } else {
                list.push(model);
            }
        }
    }
    *CLAUDE_MODELS.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), list.clone()));
    list
}

async fn claude_rpc_models() -> Result<Vec<ModelOption>> {
    let dir = tempfile::tempdir()?;
    let args = ["-p", "--no-session-persistence", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"].map(String::from);
    let mut proc = crate::drivers::Proc::spawn("claude", &args, dir.path())?;
    proc.send(&json!({"type": "control_request", "request_id": "emp-models", "request": {"subtype": "initialize"}})).await?;
    while let Some(record) = proc.next().await {
        if record["type"] == "control_response" && record["response"]["request_id"] == "emp-models" {
            let models = record["response"]["response"]["models"].as_array().into_iter().flatten().filter_map(|m| {
                let id = m["value"].as_str()?;
                Some(ModelOption {
                    id: id.into(),
                    label: m["displayName"].as_str().unwrap_or(id).into(),
                    group: Some("anthropic".into()),
                    context: family_window(id),
                    efforts: m["supportedEffortLevels"].as_array().map(|values| {
                        values.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()
                    }),
                })
            }).collect();
            proc.shutdown().await;
            return Ok(models);
        }
    }
    Ok(Vec::new())
}

fn claude_defaults() -> Vec<ModelOption> {
    [
        (FABLE_52, "Fable 5.2"),
        ("fable", "Fable (latest)"),
        ("opus", "Opus (latest)"),
        ("opus[1m]", "Opus, 1M context"),
        ("sonnet", "Sonnet (latest)"),
        ("sonnet[1m]", "Sonnet, 1M context"),
        ("haiku", "Haiku (latest)"),
    ]
    .into_iter()
    .map(|(id, label)| ModelOption {
        id: id.into(),
        label: label.into(),
        group: Some("anthropic".into()),
        context: family_window(id),
        efforts: Some(levels(CLAUDE_EFFORTS)),
    })
    .collect()
}

fn hermes(profile: Option<&str>) -> Vec<ModelOption> {
    let root = emp_core::paths::home_dir().join(".hermes");
    let dir = match profile.filter(|p| !p.is_empty() && *p != "default") {
        Some(p) => root.join("profiles").join(p),
        None => root,
    };
    let Ok(raw) = std::fs::read(dir.join("provider_models_cache.json")) else { return Vec::new() };
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&raw) else { return Vec::new() };
    let rejected = emp_import::hermes::rejected_models(profile.unwrap_or("default"), emp_core::now_ms() - 3_600_000).unwrap_or_default();
    hermes_cached_models(&v).into_iter().filter(|m| !rejected.contains(&m.id)).collect()
}

fn hermes_cached_models(v: &serde_json::Value) -> Vec<ModelOption> {
    let mut out = Vec::new();
    for (provider, entry) in v.as_object().into_iter().flatten() {
        // A curated outage fallback isn't the account's discovered model catalogue.
        if entry["fallback"] == true {
            continue;
        }
        let name = match provider.as_str() {
            "openai-codex" => "ChatGPT",
            "copilot" => "GitHub Copilot",
            "anthropic" => "Anthropic API",
            "claude-subscription-directsdk-experimental" => "Claude subscription (experimental)",
            _ => provider,
        };
        let mut models: Vec<_> = entry["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m.as_str())
            .collect();
        // Do not invent routes on other providers, empty catalogues or outage fallbacks.
        // Hermes still validates the selected model through its provider before a prompt.
        let release = match provider.as_str() {
            "openai" | "openai-codex" => Some(SOL_62),
            "anthropic" | "claude-subscription-directsdk-experimental" => Some(FABLE_52),
            _ => None,
        };
        if !models.is_empty() && let Some(release) = release
            && !models.iter().any(|m| m.trim_end_matches("[1m]") == release)
        {
            models.push(release);
        }
        for m in models {
            out.push(ModelOption {
                id: format!("{provider}:{m}"),
                label: format!("{m} · {name}"),
                group: Some(name.to_string()),
                context: match m.trim_end_matches("[1m]") {
                    SOL_62 | FABLE_52 => family_window(m),
                    _ => None,
                },
                efforts: None,
            });
        }
    }
    out.sort_by(|a, b| a.group.cmp(&b.group).then(a.label.cmp(&b.label)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hermes_choices_keep_the_provider_visible_and_skip_fallbacks() {
        let m = without_copilot(hermes_cached_models(&serde_json::json!({
            "copilot": {"models": ["gpt-6.1-sol"]},
            "openai-codex": {"models": ["gpt-6.1-sol"]},
            "anthropic": {"models": ["claude-example"], "fallback": true}
        })));
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].id, "openai-codex:gpt-6.1-sol");
        assert_eq!(m[0].label, "gpt-6.1-sol · ChatGPT");
        assert_eq!(m[1].id, "openai-codex:gpt-6.2-sol");
    }

    #[test]
    fn new_releases_fill_stale_catalogues_without_replacing_harness_metadata() {
        let m = codex_cached_models(&serde_json::json!({"models": [{"slug": "gpt-6.1-sol"}]}));
        assert_eq!(m[0].id, SOL_62);
        assert_eq!(m[0].context, Some(SOL_62_CODEX_WINDOW));
        let m = codex_cached_models(&serde_json::json!({"models": [
            {"slug": SOL_62, "display_name": "Sol from Codex", "context_window": 1_000_000}
        ]}));
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].label, "Sol from Codex");
        assert_eq!(m[0].context, Some(1_000_000));
        assert_eq!(codex_cached_models(&serde_json::Value::Null)[0].id, SOL_62);

        let m = hermes_cached_models(&serde_json::json!({
            "claude-subscription-directsdk-experimental": {"models": ["claude-fable-5-1[1m]"]},
            "anthropic": {"models": ["claude-fable-5-1"], "fallback": true},
            "openai-codex": {"models": ["gpt-6.1-sol"], "fallback": true},
            "openai": {"models": []},
            "custom": {"models": ["claude-fable-5-1"]}
        }));
        let fable = m.iter().find(|m| m.id == format!("claude-subscription-directsdk-experimental:{FABLE_52}")).unwrap();
        assert_eq!(fable.label, "claude-fable-5-2 · Claude subscription (experimental)");
        assert_eq!(fable.context, Some(1_000_000));
        assert!(!m.iter().any(|m| m.id.starts_with("anthropic:") || m.id.starts_with("openai")));
        assert_eq!(m.iter().filter(|m| m.id.starts_with("custom:")).count(), 1);

        let m = hermes_cached_models(&serde_json::json!({
            "anthropic": {"models": ["claude-fable-5-2[1m]"]},
            "openai-codex": {"models": [SOL_62]}
        }));
        assert_eq!(m.len(), 2);
        assert_eq!(m.iter().find(|m| m.id.ends_with(SOL_62)).unwrap().context, Some(1_050_000));
        for id in [FABLE_52, "fable"] {
            assert_eq!(claude_defaults().iter().find(|m| m.id == id).unwrap().context, Some(1_000_000));
        }
    }

    #[test]
    fn copilot_is_excluded_across_harnesses_and_provider_aliases() {
        for id in ["copilot:gpt-6-astra", "copilot-acp:gpt-6.1-sol", "github-copilot/gpt-6-astra", "GitHub_Copilot/gpt-6-astra"] {
            assert!(is_copilot_model(id), "{id}");
        }
        let m = without_copilot(vec![
            ModelOption { id: "gpt-6.1-sol".into(), label: "GPT Sol".into(), group: Some("GitHub Copilot".into()), context: None, efforts: None },
            ModelOption { id: "openai/gpt-6.1-sol".into(), label: "GPT Sol".into(), group: Some("openai".into()), context: None, efforts: None },
        ]);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].id, "openai/gpt-6.1-sol");
    }

    #[test]
    fn parses_pi_table() {
        let text = "provider       model                       context  max-out\nanthropic      claude-fable-5-1            1M       128K\nopenai-codex   gpt-6.1-sol                 272K     128K\n";
        let m = parse_pi(text);
        assert_eq!(m.len(), 2);
        assert_eq!(m[1].id, "openai-codex/gpt-6.1-sol");
        assert_eq!(m[1].group.as_deref(), Some("openai-codex"));
        assert_eq!((m[0].context, m[1].context), (Some(1_000_000), Some(272_000)));
    }

    #[test]
    fn parses_agy_models() {
        let m = parse_agy("Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n");
        assert_eq!(m.len(), 2);
        assert_eq!((m[0].id.as_str(), m[0].label.as_str(), m[0].group.as_deref()), ("gemini-4-argon-medium", "Gemini 4 Argon (Medium)", Some("google")));
        assert_eq!(m[1].group.as_deref(), Some("anthropic"));
        assert_eq!(family_window("opus[1m]"), Some(1_000_000));
    }
}
