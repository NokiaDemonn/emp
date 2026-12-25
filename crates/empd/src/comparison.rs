//! Git writes only to EMP-owned repositories. No branch, checkout, stash or setup
//! in the user's repository. Native tools still have the selected profile's permissions.
use crate::{code, state::State};
use anyhow::{Context, Result, ensure};
use emp_protocol::{AgentJob, ComparisonPlan, JobAttempt, JobPreview};
use std::{
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const MAX_OUTPUT: usize = 4 * 1024 * 1024;
const MAX_PREVIEW: usize = 128 * 1024;

struct Output {
    bytes: Vec<u8>,
    limited: bool,
}

async fn run(dir: &Path, args: &[&str], cap: usize) -> Result<Output> {
    // No inherited environment, authentication prompts, global helpers, hooks or network.
    let operation = async {
        let mut child = Command::new("/usr/bin/git")
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("LC_ALL", "C")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_LITERAL_PATHSPECS", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_ALLOW_PROTOCOL", "file")
            .args([
                "--no-pager",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "credential.helper=",
                "-c",
                "submodule.recurse=false",
                "-c",
                "core.untrackedCache=false",
            ])
            .current_dir(dir)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("Git is unavailable.")?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .context("Git output unavailable.")?
            .take(cap as u64 + 1)
            .read_to_end(&mut bytes)
            .await?;
        let limited = bytes.len() > cap;
        if limited {
            bytes.truncate(cap);
        }
        let status = child.wait().await?;
        let diff = args.contains(&"--no-index") && status.code() == Some(1);
        ensure!(
            status.success() || limited || diff,
            "Git could not complete this step. Check the folder and local Git installation."
        );
        Ok(Output { bytes, limited })
    };
    timeout(Duration::from_secs(45), operation)
        .await
        .context("The local Git operation timed out.")?
}

async fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = run(dir, args, MAX_OUTPUT).await?;
    ensure!(!out.limited, "This repository exceeds the comparison limit.");
    String::from_utf8(out.bytes).context("Use a repository with UTF-8 paths.")
}

fn valid_revision(hash: &str) -> bool {
    matches!(hash.len(), 40 | 64) && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

// Check common private paths before copying any objects. The user must still trust their
// chosen revision. Filenames cannot establish that all committed content is safe.
fn private(path: &str) -> bool {
    path.len() > 1024
        || path.chars().any(char::is_control)
        || path.split('/').any(|part| {
            let n = part.to_ascii_lowercase();
            matches!(
                n.as_str(),
                "" | "."
                    | ".."
                    | ".git"
                    | ".aws"
                    | ".ssh"
                    | ".gnupg"
                    | ".netrc"
                    | ".npmrc"
                    | ".pypirc"
                    | ".git-credentials"
                    | ".claude"
                    | ".codex"
                    | ".hermes"
                    | ".pi"
                    | ".kube"
                    | ".docker"
                    | "id_rsa"
                    | "id_ed25519"
                    | "auth.json"
                    | "credentials"
                    | "credentials.json"
                    | "secrets"
                    | "secrets.json"
                    | "service-account.json"
            ) || n.ends_with("-mcp.json")
                || n.starts_with(".env") && !matches!(n.as_str(), ".env.example" | ".env.sample" | ".env.template")
                || [".pem", ".p12", ".pfx", ".key", ".kdbx", ".jks", ".mobileprovision"]
                    .iter()
                    .any(|ext| n.ends_with(ext))
                || n.contains('\\')
        })
}

async fn check_tree(root: &Path, revision: &str) -> Result<()> {
    ensure!(valid_revision(revision), "Invalid revision.");
    let listing = git(root, &["ls-tree", "-rlz", "--full-tree", revision]).await?;
    let mut total = 0_u64;
    let mut links = 0;
    for line in listing.split_terminator('\0') {
        let (data, path) = line.split_once('\t').context("Could not verify this revision.")?;
        ensure!(
            !private(path),
            "A private or unsupported path is tracked in this commit. Use a clean source revision or two empty drafts."
        );
        let mut fields = data.split_whitespace();
        let mode = fields.next();
        ensure!(fields.next() == Some("blob"), "Use a revision without submodules.");
        let oid = fields
            .next()
            .filter(|h| valid_revision(h))
            .context("Could not verify a file.")?;
        let size = fields.next().context("Missing object length.")?.parse::<u64>()?;
        total = total.saturating_add(size);
        ensure!(total <= 512 * 1024 * 1024, "This revision is larger than 512 MiB.");
        if mode == Some("120000") {
            links += 1;
            ensure!(links <= 24 && size <= 1024, "Too many or oversized linked files.");
            let to = git(root, &["cat-file", "blob", oid]).await?;
            ensure!(
                !Path::new(&to).is_absolute() && !private(&to),
                "Use a revision without external links."
            );
        }
    }
    Ok(())
}

async fn root(state: &State, id: String) -> Result<PathBuf> {
    let folder = state
        .with_store(move |s| Ok(code::verified_root(s, &id)))
        .await?
        .context("Choose a project folder you trust.")?;
    let data = state.data_dir.canonicalize()?;
    ensure!(
        !data.starts_with(&folder) && !folder.starts_with(data),
        "Choose a project outside EMP's data folder."
    );
    Ok(folder)
}

pub async fn plan(state: &State, project_id: String) -> Result<ComparisonPlan> {
    let project = root(state, project_id.clone()).await?;
    let base = git(&project, &["rev-parse", "--show-toplevel"])
        .await
        .ok()
        .and_then(|s| PathBuf::from(s.trim_end_matches('\n')).canonicalize().ok());
    ensure!(
        base.as_ref() == Some(&project),
        "Choose the top folder of a Git project or use two empty drafts."
    );
    let revision = git(&project, &["rev-parse", "--verify", "HEAD^{commit}"])
        .await
        .map_err(|_| anyhow::anyhow!("Commit a starting version or use two empty drafts."))?
        .trim()
        .to_owned();
    check_tree(&project, &revision).await?;
    let changes = git(
        &project,
        &[
            "status",
            "--porcelain=v1",
            "--no-renames",
            "--untracked-files=normal",
            "--ignore-submodules=all",
            "-z",
        ],
    )
    .await?;
    let mut dirty = changes
        .split_terminator('\0')
        .filter_map(|line| line.get(3..))
        .map(|path| {
            if private(path.trim_end_matches('/')) {
                "Private file (excluded)".to_owned()
            } else {
                path.chars().take(256).collect()
            }
        })
        .take(41)
        .collect::<Vec<_>>();
    let more = dirty.len() > 40;
    dirty.truncate(40);
    Ok(ComparisonPlan {
        project_id,
        revision,
        dirty,
        more,
    })
}

fn folder_path(data: &Path, job: &str, attempt: &str) -> Result<PathBuf> {
    ensure!(
        ulid::Ulid::from_string(job).is_ok() && ulid::Ulid::from_string(attempt).is_ok(),
        "Invalid comparison id."
    );
    Ok(data.canonicalize()?.join("Comparisons").join(job).join(attempt))
}

fn existing_folder(data: &Path, job: &str, attempt: &str) -> Result<PathBuf> {
    let folder = folder_path(data, job, attempt)?;
    ensure!(
        folder.is_dir() && folder.canonicalize()? == folder,
        "This comparison folder has moved."
    );
    Ok(folder)
}

/// An imported working directory alone cannot authorize reading EMP's own data.
pub fn thread_folder(store: &emp_core::Store, data: &Path, thread: &str) -> Option<PathBuf> {
    let cwd = store.get_thread(thread).ok()??.cwd?;
    let folder = emp_import::util::expand_home(&cwd);
    let id = folder.file_name()?.to_str()?;
    let job = folder.parent()?.file_name()?.to_str()?;
    let expected = existing_folder(data, job, id).ok()?;
    if folder != expected {
        return None;
    }
    let record = store.agent_job(job).ok()?;
    (record.brief.is_some()
        && record
            .attempts
            .iter()
            .any(|a| a.id == id && a.thread_id.as_deref() == Some(thread)))
    .then_some(expected)
}

fn make_dir(path: &Path, new: bool) -> Result<()> {
    if let Err(e) = std::fs::DirBuilder::new().mode(0o700).create(path) {
        ensure!(
            !new && e.kind() == std::io::ErrorKind::AlreadyExists,
            "Could not reserve a new comparison folder."
        );
    }
    ensure!(
        path.is_dir() && path.canonicalize()? == path,
        "Use a local comparison folder without aliases."
    );
    Ok(())
}

pub async fn create(state: &State, job: &AgentJob, a: &JobAttempt) -> Result<PathBuf> {
    let folder = folder_path(&state.data_dir, &job.id, &a.id)?;
    let parent = folder.parent().context("Invalid folder.")?;
    make_dir(parent.parent().context("Invalid path.")?, false)?;
    make_dir(parent, false)?;
    if let Some(revision) = &job.revision {
        let original = root(state, job.project_id.clone().context("No source project.")?).await?;
        // Resolve the exact confirmed object on a retry, even if the branch has advanced.
        check_tree(&original, revision).await?;
        let repo = folder.with_extension("git");
        make_dir(&repo, true)?;
        let source = original.to_str().context("Unsupported folder name.")?;
        let format = if revision.len() == 64 {
            "--object-format=sha256"
        } else {
            "--object-format=sha1"
        };
        git(&repo, &["init", "--bare", "--quiet", "--template=", format]).await?;
        git(
            &repo,
            &[
                "fetch",
                "--quiet",
                "--no-tags",
                "--no-write-fetch-head",
                "--depth=1",
                "--no-recurse-submodules",
                "--",
                source,
                &format!("{revision}:refs/heads/emp-base"),
            ],
        )
        .await?;
        ensure!(!folder.exists(), "Comparison folder in use.");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "--detach",
                folder.to_str().context("Unsupported working folder.")?,
                revision,
            ],
        )
        .await?;
        ensure!(
            git(&folder, &["rev-parse", "HEAD"]).await?.trim() == revision,
            "Could not verify the checked-out revision."
        );
    } else {
        make_dir(&folder, true)?;
    }
    existing_folder(&state.data_dir, &job.id, &a.id)
}

fn clip(text: &mut String, n: usize) -> bool {
    if text.len() <= n {
        return false;
    }
    text.truncate(text.floor_char_boundary(n));
    true
}

pub async fn preview(state: &State, job: AgentJob, a: JobAttempt) -> Result<JobPreview> {
    ensure!(job.brief.is_some(), "Only comparisons have a version preview.");
    let folder = existing_folder(&state.data_dir, &job.id, &a.id)?;
    let mut result = JobPreview {
        folder: folder.display().to_string(),
        summary: String::new(),
        patch: String::new(),
        limited: false,
    };
    let Some(base) = job.revision else {
        match code::read_text(&folder, "DRAFT.md") {
            Ok(mut text) => {
                result.limited = clip(&mut text, MAX_PREVIEW);
                result.patch = text;
                result.summary = "DRAFT.md".into();
            }
            Err(_) => result.summary = "No readable DRAFT.md yet. Check the agent’s reply in chat.".into(),
        }
        return Ok(result);
    };
    ensure!(valid_revision(&base), "Missing comparison base.");
    let repo = folder.with_extension("git");
    let link = folder.join(".git");
    ensure!(
        repo.canonicalize()? == repo
            && link.symlink_metadata()?.is_file()
            && link.metadata()?.len() < 4096
            && std::fs::read_to_string(&link)?.trim_end() == format!("gitdir: {}/worktrees/{}", repo.display(), a.id),
        "This worktree was moved or unlinked."
    );
    let names = git(
        &folder,
        &[
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            &base,
            "--",
        ],
    )
    .await?;
    let mut tracked = vec![];
    for name in names.split_terminator('\0') {
        if private(name) || tracked.len() >= 80 {
            result.limited = true;
            continue;
        }
        tracked.push(name);
    }
    if !tracked.is_empty() {
        for (flag, cap, dest) in [
            ("--stat", 8192, &mut result.summary),
            ("--patch", MAX_PREVIEW, &mut result.patch),
        ] {
            let mut args = vec![
                "diff",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                flag,
                &base,
                "--",
            ];
            args.extend_from_slice(&tracked);
            let out = run(&folder, &args, cap).await?;
            result.limited |= out.limited || std::str::from_utf8(&out.bytes).is_err();
            *dest = String::from_utf8_lossy(&out.bytes).into_owned();
        }
    }
    let others = git(&folder, &["ls-files", "-z", "--others", "--exclude-standard"]).await?;
    for (index, path) in others.split_terminator('\0').enumerate() {
        if index >= 40 || result.patch.len() >= MAX_PREVIEW {
            result.limited = true;
            break;
        }
        if private(path) {
            result.limited = true;
            continue;
        }
        result.summary.push_str(&format!("+ {path} (new)\n"));
        // Never follow a link or show binary data from an untracked path.
        if code::read_text(&folder, path).is_err() {
            result.limited = true;
            continue;
        }
        let out = run(
            &folder,
            &[
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--patch",
                "--",
                "/dev/null",
                path,
            ],
            MAX_PREVIEW - result.patch.len(),
        )
        .await?;
        result.limited |= out.limited || std::str::from_utf8(&out.bytes).is_err();
        result.patch.push_str(&String::from_utf8_lossy(&out.bytes));
    }
    result.limited |= clip(&mut result.patch, MAX_PREVIEW) || result.patch.contains("Binary files ");
    result.limited |= clip(&mut result.summary, 8192);
    if result.summary.is_empty() {
        result.summary = "No visible changes from the confirmed revision.".into();
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    use emp_protocol::JobStage;
    use std::fs;
    use ulid::Ulid;

    #[test]
    fn excludes_private_paths_and_prevents_arbitrary_folder_selection() {
        for name in [
            ".env.local",
            "app/id_rsa",
            ".ssh/key",
            "config/credentials.json",
            "../file.ts",
            "a/.git/hooks/test",
            "a.pem",
        ] {
            assert!(private(name), "{name}");
        }
        assert!(!private("src/header.tsx"));
        assert!(!private(".env.example"));
        assert!(folder_path(Path::new("/tmp"), "../job", "a").is_err());
        assert!(!valid_revision("--help"));
    }

    #[tokio::test]
    async fn compare_starts_from_one_commit_and_preserves_uncommitted_files_and_original_refs() -> Result<()> {
        let tmp = tempfile::Builder::new().prefix("emp-pair-").tempdir()?;
        let root = tmp.path().canonicalize()?;
        let project = root.join("fixture");
        let data = root.join("data");
        fs::create_dir_all(project.join("src"))?;
        fs::create_dir_all(&data)?;
        let state = State::open(data)?;
        let path = project.display().to_string();
        let pid = state
            .with_store(move |s| Ok(s.create_project(&path, Some("Fixture"))?.id))
            .await?;
        git(&project, &["init", "--quiet", "--template="]).await?;
        fs::write(project.join("src/test.ts"), "export const old = true;\n")?;
        git(&project, &["add", "src"]).await?;
        git(
            &project,
            &[
                "-c",
                "user.email=fixture@local.invalid",
                "-c",
                "user.name=Fixture",
                "commit",
                "-m",
                "test",
            ],
        )
        .await?;
        let before = git(&project, &["worktree", "list", "--porcelain"]).await?;
        fs::write(project.join("src/test.ts"), "unsaved changes\n")?;
        fs::write(project.join("draft.txt"), "keep me")?;
        let plan = plan(&state, pid.clone()).await?;
        assert!(plan.dirty.contains(&"draft.txt".into()) && plan.dirty.contains(&"src/test.ts".into()));
        let make_attempt = |slot| JobAttempt {
            id: Ulid::new().to_string(),
            slot,
            number: 1,
            agent_id: "a".into(),
            agent_name: "A".into(),
            thread_id: None,
            stage: JobStage::Preparing,
            preview_port: None,
            steps: vec![],
        };
        let a = make_attempt(0);
        let b = make_attempt(1);
        let job = AgentJob {
            id: Ulid::new().to_string(),
            coordinator_id: None,
            project_id: Some(pid.clone()),
            cwd: None,
            title: "Pair".into(),
            brief: Some("Create versions".into()),
            revision: Some(plan.revision),
            chosen: None,
            reviewed: false,
            created_at: 1,
            attempts: vec![a.clone(), b.clone()],
        };
        let (x, y) = tokio::try_join!(create(&state, &job, &a), create(&state, &job, &b))?;
        assert_ne!(x, y);
        for tree in [&x, &y] {
            assert!(!tree.join("draft.txt").exists());
            assert_eq!(fs::read_to_string(tree.join("src/test.ts"))?, "export const old = true;\n");
        }
        fs::write(x.join("src/test.ts"), "export const newer = true;\n")?;
        fs::write(x.join("src/new.ts"), "export const created = 1;\n")?;
        fs::write(x.join(".env"), "PLACEHOLDER_OFFLINE")?;
        std::os::unix::fs::symlink(project.join("draft.txt"), x.join("external.ts"))?;
        let diff = preview(&state, job.clone(), a.clone()).await?;
        assert!(diff.patch.contains("newer") && diff.patch.contains("created = 1"));
        assert!(diff.limited && !diff.patch.contains("PLACEHOLDER_OFFLINE") && !diff.patch.contains("keep me"));
        assert!(preview(&state, job.clone(), b).await?.patch.is_empty());
        assert_eq!(fs::read_to_string(project.join("src/test.ts"))?, "unsaved changes\n");
        assert_eq!(git(&project, &["worktree", "list", "--porcelain"]).await?, before);
        fs::write(project.join(".env"), "PLACEHOLDER_OFFLINE")?;
        git(&project, &["add", ".env"]).await?;
        git(
            &project,
            &[
                "-c",
                "user.email=fixture@local.invalid",
                "-c",
                "user.name=Fixture",
                "commit",
                "-m",
                "unsupported",
            ],
        )
        .await?;
        assert!(super::plan(&state, pid).await.is_err());
        assert!(create(&state, &job, &a).await.is_err());
        Ok(())
    }
}
