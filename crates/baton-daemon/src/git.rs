use anyhow::{anyhow, Context, Result};
use baton_protocol::{
    ConflictEntry, ConflictSessionRef, ConflictSeverity, DiffFile, DiffFileStatus, DiffHunk,
    DiffLine, DiffLineKind, DiffStats, LineRange, SessionDiff, SessionSummary,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub worktree_path: PathBuf,
    pub branch: String,
    pub base_branch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    pub merged: bool,
    pub branch: String,
    pub commit: Option<String>,
    pub summary: String,
    pub files_changed: usize,
}

async fn run_git(cwd: &Path, args: &[&str]) -> Result<(i32, String, String)> {
    let output = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .output()
        .await
        .with_context(|| format!("failed to run git {:?} in {}", args, cwd.display()))?;
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    Ok((code, stdout, stderr))
}

pub async fn inspect_workspace_git(path: &Path) -> (bool, Option<String>, usize) {
    if !path.exists() {
        return (false, None, 0);
    }
    let Ok((code, _, _)) = run_git(path, &["rev-parse", "--is-inside-work-tree"]).await else {
        return (false, None, 0);
    };
    if code != 0 {
        return (false, None, 0);
    }

    let branch = match run_git(path, &["symbolic-ref", "--short", "HEAD"]).await {
        Ok((0, out, _)) => Some(out.trim().to_string()).filter(|s| !s.is_empty()),
        _ => match run_git(path, &["rev-parse", "--short", "HEAD"]).await {
            Ok((0, out, _)) => Some(out.trim().to_string()).filter(|s| !s.is_empty()),
            _ => Some("main".to_string()),
        },
    };

    let dirty_files = match run_git(path, &["status", "--porcelain"]).await {
        Ok((0, out, _)) => out.lines().filter(|l| !l.trim().is_empty()).count(),
        _ => 0,
    };

    (true, branch, dirty_files)
}

pub async fn ensure_git_head(repo_path: &Path) -> Result<String> {
    let (code, _, _) = run_git(repo_path, &["rev-parse", "--verify", "HEAD"]).await?;
    if code != 0 {
        let (c2, _, stderr) = run_git(
            repo_path,
            &[
                "-c",
                "user.name=Baton",
                "-c",
                "user.email=baton@local",
                "commit",
                "--allow-empty",
                "-m",
                "Initial commit",
            ],
        )
        .await?;
        if c2 != 0 {
            return Err(anyhow!("failed to initialize HEAD commit: {stderr}"));
        }
    }

    let (_, branch_out, _) = run_git(repo_path, &["symbolic-ref", "--short", "HEAD"]).await?;
    let base = branch_out.trim();
    if !base.is_empty() {
        return Ok(base.to_string());
    }
    let (_, sha_out, _) = run_git(repo_path, &["rev-parse", "--short", "HEAD"]).await?;
    Ok(sha_out.trim().to_string())
}

pub async fn create_session_worktree(
    workspace_path: &Path,
    data_dir: &Path,
    session_id: &str,
    start_from_dir: Option<&Path>,
) -> Result<Option<WorktreeInfo>> {
    let (is_git, _, _) = inspect_workspace_git(workspace_path).await;
    if !is_git {
        return Ok(None);
    }

    let base_branch = ensure_git_head(workspace_path).await?;
    let start_ref = if let Some(src_dir) = start_from_dir {
        match run_git(src_dir, &["rev-parse", "HEAD"]).await {
            Ok((0, sha, _)) if !sha.trim().is_empty() => sha.trim().to_string(),
            _ => "HEAD".to_string(),
        }
    } else {
        "HEAD".to_string()
    };

    let short_id: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let branch = format!("baton/{short_id}");
    let worktrees_root = data_dir.join("worktrees");
    tokio::fs::create_dir_all(&worktrees_root).await?;
    let wt_path = worktrees_root.join(session_id);
    if wt_path.exists() {
        let _ = tokio::fs::remove_dir_all(&wt_path).await;
    }

    let wt_str = wt_path.to_string_lossy().to_string();
    let (code, _, stderr) = run_git(
        workspace_path,
        &["worktree", "add", "-B", &branch, &wt_str, &start_ref],
    )
    .await?;
    if code != 0 {
        return Err(anyhow!("git worktree add failed: {}", stderr.trim()));
    }

    Ok(Some(WorktreeInfo {
        worktree_path: wt_path,
        branch,
        base_branch,
    }))
}

pub async fn cleanup_session_worktree(
    workspace_path: &Path,
    worktree_path: Option<&Path>,
    branch: Option<&str>,
) {
    if let Some(wt) = worktree_path {
        if wt.exists() {
            let wt_str = wt.to_string_lossy().to_string();
            let _ = run_git(workspace_path, &["worktree", "remove", "--force", &wt_str]).await;
            let _ = tokio::fs::remove_dir_all(wt).await;
        }
    }
    let _ = run_git(workspace_path, &["worktree", "prune"]).await;
    if let Some(br) = branch {
        if br.starts_with("baton/") {
            let _ = run_git(workspace_path, &["branch", "-D", br]).await;
        }
    }
}

pub async fn compute_session_diff(session: &SessionSummary) -> Result<SessionDiff> {
    let cwd = session
        .worktree_path
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(&session.workspace_path));

    if !cwd.exists() {
        return Ok(SessionDiff {
            session_id: session.id.clone(),
            workspace_path: session.workspace_path.clone(),
            branch: session.branch.clone(),
            files: vec![],
            stats: DiffStats::default(),
        });
    }

    let (is_git, current_branch, _) = inspect_workspace_git(&cwd).await;
    if !is_git {
        return Ok(SessionDiff {
            session_id: session.id.clone(),
            workspace_path: session.workspace_path.clone(),
            branch: session.branch.clone(),
            files: vec![],
            stats: DiffStats::default(),
        });
    }

    // Determine diff base (merge-base against base_branch if worktree, else HEAD)
    let mut base_ref = "HEAD".to_string();
    if let Some(base_branch) = session.base_branch.as_deref() {
        if let Ok((0, mb, _)) = run_git(&cwd, &["merge-base", base_branch, "HEAD"]).await {
            let trimmed = mb.trim();
            if !trimmed.is_empty() {
                base_ref = trimmed.to_string();
            }
        }
    }

    let raw_diff = match run_git(&cwd, &["diff", "--no-color", "--unified=3", &base_ref]).await {
        Ok((0, out, _)) => out,
        _ => match run_git(&cwd, &["diff", "--no-color", "--unified=3"]).await {
            Ok((_, out, _)) => out,
            Err(_) => String::new(),
        },
    };

    let mut files = parse_unified_diff(&raw_diff);

    // Also include untracked text files so newly created files appear immediately before `git add`.
    if let Ok((0, untracked_out, _)) =
        run_git(&cwd, &["ls-files", "--others", "--exclude-standard"]).await
    {
        for rel in untracked_out.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if files.iter().any(|f| f.path == rel) {
                continue;
            }
            let full = cwd.join(rel);
            if let Ok(bytes) = tokio::fs::read(&full).await {
                if bytes.len() <= 256 * 1024 && !bytes.contains(&0) {
                    let text = String::from_utf8_lossy(&bytes);
                    let content_lines: Vec<&str> = text.lines().collect();
                    let line_count = content_lines.len();
                    let mut diff_lines = Vec::with_capacity(line_count);
                    let mut patch = format!(
                        "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{line_count} @@\n"
                    );
                    for (idx, line) in content_lines.iter().enumerate() {
                        diff_lines.push(DiffLine {
                            kind: DiffLineKind::Add,
                            old_line: None,
                            new_line: Some((idx + 1) as u32),
                            content: (*line).to_string(),
                        });
                        patch.push('+');
                        patch.push_str(line);
                        patch.push('\n');
                    }
                    let hunks = if line_count > 0 {
                        vec![DiffHunk {
                            header: format!("@@ -0,0 +1,{line_count} @@"),
                            old_start: 0,
                            old_lines: 0,
                            new_start: 1,
                            new_lines: line_count as u32,
                            lines: diff_lines,
                        }]
                    } else {
                        vec![]
                    };
                    files.push(DiffFile {
                        path: rel.to_string(),
                        old_path: None,
                        status: DiffFileStatus::Untracked,
                        additions: line_count,
                        deletions: 0,
                        patch,
                        hunks,
                    });
                }
            }
        }
    }

    let stats = DiffStats {
        files_changed: files.len(),
        additions: files.iter().map(|f| f.additions).sum(),
        deletions: files.iter().map(|f| f.deletions).sum(),
    };

    Ok(SessionDiff {
        session_id: session.id.clone(),
        workspace_path: session.workspace_path.clone(),
        branch: session.branch.clone().or(current_branch),
        files,
        stats,
    })
}

pub fn parse_unified_diff(raw: &str) -> Vec<DiffFile> {
    let mut files: Vec<DiffFile> = Vec::new();
    let mut current_file: Option<DiffFile> = None;
    let mut current_hunk: Option<DiffHunk> = None;
    let mut old_ln: u32 = 0;
    let mut new_ln: u32 = 0;

    let flush_hunk = |file: &mut Option<DiffFile>, hunk: &mut Option<DiffHunk>| {
        if let (Some(f), Some(h)) = (file.as_mut(), hunk.take()) {
            f.hunks.push(h);
        }
    };

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            flush_hunk(&mut current_file, &mut current_hunk);
            if let Some(f) = current_file.take() {
                files.push(f);
            }
            let (old_p, new_p) = parse_diff_git_paths(rest);
            current_file = Some(DiffFile {
                path: new_p,
                old_path: old_p,
                status: DiffFileStatus::Modified,
                additions: 0,
                deletions: 0,
                patch: format!("{line}\n"),
                hunks: Vec::new(),
            });
            continue;
        }

        let Some(cf) = current_file.as_mut() else {
            continue;
        };
        cf.patch.push_str(line);
        cf.patch.push('\n');

        if line.starts_with("new file mode") {
            cf.status = DiffFileStatus::Added;
            continue;
        }
        if line.starts_with("deleted file mode") {
            cf.status = DiffFileStatus::Deleted;
            continue;
        }
        if let Some(from) = line.strip_prefix("rename from ") {
            cf.status = DiffFileStatus::Renamed;
            cf.old_path = Some(from.trim().to_string());
            continue;
        }
        if let Some(to) = line.strip_prefix("rename to ") {
            cf.status = DiffFileStatus::Renamed;
            cf.path = to.trim().to_string();
            continue;
        }
        if line.starts_with("index ")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
            || line.starts_with("similarity index")
            || line.starts_with("old mode")
            || line.starts_with("new mode")
            || line.starts_with("Binary files ")
        {
            continue;
        }

        if line.starts_with("@@ ") {
            if let Some(prev_hunk) = current_hunk.take() {
                cf.hunks.push(prev_hunk);
            }
            if let Some((os, ol, ns, nl)) = parse_hunk_header(line) {
                old_ln = os;
                new_ln = ns;
                current_hunk = Some(DiffHunk {
                    header: line.to_string(),
                    old_start: os,
                    old_lines: ol,
                    new_start: ns,
                    new_lines: nl,
                    lines: Vec::new(),
                });
            }
            continue;
        }

        if let Some(hunk) = current_hunk.as_mut() {
            if line.starts_with("\\ No newline at end of file") {
                continue;
            }
            if let Some(added) = line.strip_prefix('+') {
                cf.additions += 1;
                hunk.lines.push(DiffLine {
                    kind: DiffLineKind::Add,
                    old_line: None,
                    new_line: Some(new_ln),
                    content: added.to_string(),
                });
                new_ln += 1;
            } else if let Some(deleted) = line.strip_prefix('-') {
                cf.deletions += 1;
                hunk.lines.push(DiffLine {
                    kind: DiffLineKind::Del,
                    old_line: Some(old_ln),
                    new_line: None,
                    content: deleted.to_string(),
                });
                old_ln += 1;
            } else {
                let ctx = line.strip_prefix(' ').unwrap_or(line);
                hunk.lines.push(DiffLine {
                    kind: DiffLineKind::Context,
                    old_line: Some(old_ln),
                    new_line: Some(new_ln),
                    content: ctx.to_string(),
                });
                old_ln += 1;
                new_ln += 1;
            }
        }
    }

    flush_hunk(&mut current_file, &mut current_hunk);
    if let Some(f) = current_file {
        files.push(f);
    }
    files
}

fn parse_diff_git_paths(rest: &str) -> (Option<String>, String) {
    // Handles `a/foo/bar.rs b/foo/bar.rs`
    if let Some((left, right)) = rest.split_once(" b/") {
        let old_p = left.strip_prefix("a/").unwrap_or(left).to_string();
        let new_p = right.to_string();
        let old_opt = if old_p != new_p { Some(old_p) } else { None };
        return (old_opt, new_p);
    }
    (None, rest.trim().to_string())
}

fn parse_hunk_header(line: &str) -> Option<(u32, u32, u32, u32)> {
    // Format: @@ -old_start[,old_lines] +new_start[,new_lines] @@ ...
    let after = line.strip_prefix("@@ -")?;
    let end_idx = after.find(" @@")?;
    let spec = &after[..end_idx];
    let (old_spec, new_spec) = spec.split_once(" +")?;
    let (os, ol) = parse_range_spec(old_spec)?;
    let (ns, nl) = parse_range_spec(new_spec)?;
    Some((os, ol, ns, nl))
}

fn parse_range_spec(spec: &str) -> Option<(u32, u32)> {
    if let Some((start, count)) = spec.split_once(',') {
        Some((start.parse().ok()?, count.parse().ok()?))
    } else {
        Some((spec.parse().ok()?, 1))
    }
}

/// Extracts modified base-file line ranges for conflict radar detection.
pub fn extract_file_modified_ranges(file: &DiffFile) -> Vec<LineRange> {
    if matches!(
        file.status,
        DiffFileStatus::Added | DiffFileStatus::Untracked
    ) {
        let end = (file.additions as u32).max(1);
        return vec![LineRange { start: 1, end }];
    }

    let mut ranges = Vec::new();
    for hunk in &file.hunks {
        let mut active_start: Option<u32> = None;
        let mut active_end: u32 = 0;
        let mut cursor_base = hunk.old_start.max(1);

        for dl in &hunk.lines {
            match dl.kind {
                DiffLineKind::Context => {
                    if let Some(s) = active_start.take() {
                        ranges.push(LineRange {
                            start: s,
                            end: active_end.max(s),
                        });
                    }
                    if let Some(ol) = dl.old_line {
                        cursor_base = ol + 1;
                    }
                }
                DiffLineKind::Del => {
                    let line_no = dl.old_line.unwrap_or(cursor_base).max(1);
                    if active_start.is_none() {
                        active_start = Some(line_no);
                    }
                    active_end = line_no;
                    cursor_base = line_no + 1;
                }
                DiffLineKind::Add => {
                    let anchor = cursor_base.max(1);
                    if active_start.is_none() {
                        active_start = Some(anchor);
                    }
                    active_end = active_end.max(anchor);
                }
            }
        }
        if let Some(s) = active_start.take() {
            ranges.push(LineRange {
                start: s,
                end: active_end.max(s),
            });
        }
    }

    if ranges.is_empty() && !file.hunks.is_empty() {
        for h in &file.hunks {
            let start = h.old_start.max(1);
            let end = start + h.old_lines.max(1) - 1;
            ranges.push(LineRange { start, end });
        }
    }
    ranges
}

pub async fn compute_workspace_conflicts(
    workspace_path: &str,
    sessions: &[SessionSummary],
) -> Vec<ConflictEntry> {
    // Consider sessions belonging to workspace_path that use worktrees (and are not stopped)
    let relevant: Vec<&SessionSummary> = sessions
        .iter()
        .filter(|s| {
            s.workspace_path == workspace_path
                && s.worktree_path.is_some()
                && s.status != baton_protocol::SessionStatus::Stopped
        })
        .collect();

    if relevant.len() < 2 {
        return Vec::new();
    }

    let mut per_file: BTreeMap<String, Vec<ConflictSessionRef>> = BTreeMap::new();

    for sess in relevant {
        let Ok(diff) = compute_session_diff(sess).await else {
            continue;
        };
        for file in &diff.files {
            let ranges = extract_file_modified_ranges(file);
            per_file
                .entry(file.path.clone())
                .or_default()
                .push(ConflictSessionRef {
                    session_id: sess.id.clone(),
                    session_title: sess.title.clone(),
                    agent_id: sess.agent_id.clone(),
                    branch: sess.branch.clone(),
                    ranges,
                });
        }
    }

    let mut entries = Vec::new();
    for (file_path, refs) in per_file {
        if refs.len() < 2 {
            continue;
        }
        let mut overlaps = Vec::new();
        for i in 0..refs.len() {
            for j in (i + 1)..refs.len() {
                for r1 in &refs[i].ranges {
                    for r2 in &refs[j].ranges {
                        if let Some(inter) = r1.intersection(*r2) {
                            overlaps.push(inter);
                        }
                    }
                }
            }
        }
        let severity = if overlaps.is_empty() {
            ConflictSeverity::Warning
        } else {
            ConflictSeverity::Conflict
        };
        entries.push(ConflictEntry {
            workspace_path: workspace_path.to_string(),
            file_path,
            severity,
            overlapping_lines: overlaps,
            sessions: refs,
        });
    }

    entries
}

pub async fn merge_session_worktree(session: &SessionSummary) -> Result<MergeResult> {
    let wt_str = session
        .worktree_path
        .as_deref()
        .ok_or_else(|| anyhow!("session does not use an isolated git worktree"))?;
    let wt_path = PathBuf::from(wt_str);
    let ws_path = PathBuf::from(&session.workspace_path);
    let branch = session
        .branch
        .clone()
        .ok_or_else(|| anyhow!("session has no worktree branch"))?;

    let diff_before = compute_session_diff(session).await?;
    let files_changed = diff_before.stats.files_changed;

    // Stage and commit any uncommitted changes inside the worktree first
    let (_, status_out, _) = run_git(&wt_path, &["status", "--porcelain"]).await?;
    if !status_out.trim().is_empty() {
        let (c1, _, e1) = run_git(&wt_path, &["add", "-A"]).await?;
        if c1 != 0 {
            return Err(anyhow!("git add in worktree failed: {e1}"));
        }
        let msg = format!("baton: {} ({})", session.title, session.agent_id);
        let (c2, _, e2) = run_git(
            &wt_path,
            &[
                "-c",
                "user.name=Baton",
                "-c",
                "user.email=baton@local",
                "commit",
                "-m",
                &msg,
            ],
        )
        .await?;
        if c2 != 0 && !e2.contains("nothing to commit") {
            return Err(anyhow!("git commit in worktree failed: {e2}"));
        }
    }

    // Merge worktree branch into base workspace
    let (mcode, mout, merr) = run_git(
        &ws_path,
        &[
            "-c",
            "user.name=Baton",
            "-c",
            "user.email=baton@local",
            "merge",
            "--no-edit",
            &branch,
        ],
    )
    .await?;

    if mcode != 0 {
        let _ = run_git(&ws_path, &["merge", "--abort"]).await;
        return Err(anyhow!(
            "merge conflict merging `{}` into `{}`: {}",
            branch,
            ws_path.display(),
            merr.trim()
        ));
    }

    let commit = match run_git(&ws_path, &["rev-parse", "--short", "HEAD"]).await {
        Ok((0, sha, _)) => Some(sha.trim().to_string()),
        _ => None,
    };

    Ok(MergeResult {
        merged: true,
        branch: branch.clone(),
        commit,
        summary: if mout.trim().is_empty() {
            format!("Merged {branch} cleanly.")
        } else {
            mout.lines().next().unwrap_or("Merged.").to_string()
        },
        files_changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unified_diff_parser_extracts_hunks_and_ranges() {
        let sample = "\
diff --git a/src/lib.rs b/src/lib.rs
index 1111111..2222222 100644
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -10,4 +10,5 @@ fn demo() {
     let a = 1;
-    let b = 2;
+    let b = 20;
+    let c = 30;
     println!(\"{}\", a + b);
";
        let files = parse_unified_diff(sample);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "src/lib.rs");
        assert_eq!(files[0].additions, 2);
        assert_eq!(files[0].deletions, 1);
        assert_eq!(files[0].hunks.len(), 1);
        let ranges = extract_file_modified_ranges(&files[0]);
        assert_eq!(ranges, vec![LineRange { start: 11, end: 12 }]);
    }
}
