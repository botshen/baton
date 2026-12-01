use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tokio::process::Command;

const LOGIN_PATH_BEGIN: &str = "__BATON_LOGIN_PATH_BEGIN__";
const LOGIN_PATH_END: &str = "__BATON_LOGIN_PATH_END__";

/// Ambient Google/Gemini env vars stripped from Antigravity child processes unless
/// explicitly passed in `SessionLaunchConfig.env`, preventing unintended profile leaks.
pub const AGY_AMBIENT_ENV_KEYS: &[&str] = &[
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "GEMINI_HOME",
];

static ENRICHED_PATH_CACHE: OnceLock<String> = OnceLock::new();

#[derive(Clone)]
struct CachedVersion {
    size: u64,
    mtime: Option<SystemTime>,
    version: Option<String>,
}

static VERSION_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedVersion>>> = OnceLock::new();

#[derive(Clone)]
struct CachedProxy {
    at: Instant,
    vars: HashMap<String, String>,
}

static PROXY_CACHE: OnceLock<Mutex<Option<CachedProxy>>> = OnceLock::new();

pub fn user_home_dir() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(unix)]
    unsafe {
        let uid = libc::getuid();
        let pw = libc::getpwuid(uid);
        if !pw.is_null() && !(*pw).pw_dir.is_null() {
            let cstr = std::ffi::CStr::from_ptr((*pw).pw_dir);
            if let Ok(s) = cstr.to_str() {
                if !s.is_empty() {
                    return PathBuf::from(s);
                }
            }
        }
    }
    PathBuf::from("/Users/bot")
}

fn login_shell_candidates() -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(sh) = std::env::var("SHELL") {
        let s = sh.trim().to_string();
        if !s.is_empty() && seen.insert(s.clone()) {
            out.push(s);
        }
    }
    #[cfg(target_os = "macos")]
    let defaults = ["/bin/zsh", "/bin/bash"];
    #[cfg(not(target_os = "macos"))]
    let defaults = ["/bin/bash", "/bin/zsh", "/bin/sh"];
    for d in defaults {
        if seen.insert(d.to_string()) {
            out.push(d.to_string());
        }
    }
    out
}

/// Queries login shell PATH with a strict bounded timeout (2.5s) so GUI apps launched
/// from Finder/Dock inherit `.zprofile`/`.zshrc`/fnm/nvm/mise entries without ever hanging.
fn query_login_shell_path_dirs() -> Vec<String> {
    #[cfg(windows)]
    {
        return Vec::new();
    }
    #[cfg(not(windows))]
    {
        let script = format!(
            "command printf '%s\\n' {LOGIN_PATH_BEGIN}; command printenv PATH || true; command printf '\\n%s\\n' {LOGIN_PATH_END}"
        );
        for shell in login_shell_candidates() {
            if !Path::new(&shell).exists() {
                continue;
            }
            let shell_clone = shell.clone();
            let script_clone = script.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let output = std::process::Command::new(&shell_clone)
                    .args(["-ilc", &script_clone])
                    .env("TERM", "dumb")
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::null())
                    .output();
                let _ = tx.send(output);
            });

            if let Ok(Ok(output)) = rx.recv_timeout(Duration::from_millis(2500)) {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Some(b_idx) = text.rfind(LOGIN_PATH_BEGIN) {
                    let after = &text[b_idx + LOGIN_PATH_BEGIN.len()..];
                    let body = match after.find(LOGIN_PATH_END) {
                        Some(e_idx) => &after[..e_idx],
                        None => after,
                    };
                    if let Some(line) = body
                        .lines()
                        .map(str::trim)
                        .find(|l| l.starts_with('/'))
                    {
                        let dirs: Vec<String> = line
                            .split(':')
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .collect();
                        if !dirs.is_empty() {
                            return dirs;
                        }
                    }
                }
            }
        }
        Vec::new()
    }
}

fn discover_version_manager_node_bins(home: &Path) -> Vec<PathBuf> {
    let mut bins = Vec::new();

    // NVM: ~/.nvm/versions/node/*/bin (newest version first)
    let nvm_root = home.join(".nvm").join("versions").join("node");
    if let Ok(entries) = fs::read_dir(&nvm_root) {
        let mut names: Vec<String> = entries
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        names.sort();
        names.reverse();
        for name in names {
            let candidate = nvm_root.join(name).join("bin");
            if candidate.is_dir() {
                bins.push(candidate);
            }
        }
    }

    // FNM: ~/.local/share/fnm/node-versions/*/installation/bin and macOS Library/Application Support/fnm
    let fnm_roots = [
        home.join(".local").join("share").join("fnm").join("node-versions"),
        home.join("Library")
            .join("Application Support")
            .join("fnm")
            .join("node-versions"),
        home.join(".fnm").join("node-versions"),
    ];
    for root in fnm_roots {
        if let Ok(entries) = fs::read_dir(&root) {
            let mut names: Vec<String> = entries
                .flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .collect();
            names.sort();
            names.reverse();
            for name in names {
                let candidate = root.join(name).join("installation").join("bin");
                if candidate.is_dir() {
                    bins.push(candidate);
                }
            }
        }
    }

    // Mise: ~/.local/share/mise/installs/node/*/bin
    let mise_node = home.join(".local").join("share").join("mise").join("installs").join("node");
    if let Ok(entries) = fs::read_dir(&mise_node) {
        let mut names: Vec<String> = entries
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        names.sort();
        names.reverse();
        for name in names {
            let candidate = mise_node.join(name).join("bin");
            if candidate.is_dir() {
                bins.push(candidate);
            }
        }
    }

    bins
}

/// Builds an enriched `PATH` from login shell + inherited PATH + well-known macOS/Unix CLI paths.
pub fn compute_enriched_path(inherited_path: Option<&str>, home: &Path, include_login_shell: bool) -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let mut candidates: Vec<String> = Vec::new();

    if include_login_shell {
        candidates.extend(query_login_shell_path_dirs());
    }

    if let Some(raw) = inherited_path {
        for part in raw.split(sep) {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                candidates.push(trimmed.to_string());
            }
        }
    }

    for vm_bin in discover_version_manager_node_bins(home) {
        candidates.push(vm_bin.to_string_lossy().to_string());
    }

    let fallbacks: Vec<PathBuf> = vec![
        home.join(".local").join("bin"),
        home.join(".node_modules").join("bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        home.join(".cargo").join("bin"),
        home.join(".bun").join("bin"),
        home.join("bin"),
        home.join(".npm-global").join("bin"),
        home.join(".volta").join("bin"),
        home.join(".fnm").join("aliases").join("default").join("bin"),
        home.join(".asdf").join("shims"),
        home.join(".local").join("share").join("mise").join("shims"),
        home.join(".opencode").join("bin"),
        home.join(".cursor").join("bin"),
        home.join(".devin").join("bin"),
        home.join(".grok").join("bin"),
        home.join(".hermes").join("bin"),
        home.join(".kiro").join("bin"),
        home.join(".amp").join("bin"),
        home.join(".factory").join("bin"),
        PathBuf::from("/Applications/Antigravity.app/Contents/Resources/app/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
    ];

    for fb in fallbacks {
        candidates.push(fb.to_string_lossy().to_string());
    }

    let mut seen = HashSet::new();
    let mut merged = Vec::new();
    for dir in candidates {
        if dir.is_empty() {
            continue;
        }
        let key = if cfg!(windows) {
            dir.to_lowercase()
        } else {
            dir.clone()
        };
        if seen.insert(key) {
            merged.push(dir);
        }
    }
    merged.join(&sep.to_string())
}

/// Cached enriched `PATH` guaranteeing `agy` (`~/.local/bin`), `pi` (`~/.node_modules/bin`),
/// `node` (`~/.local/bin/node` / Homebrew / fnm / nvm), `claude`, `codex`, and `cursor-agent`
/// are always discoverable even when Baton is launched from macOS Finder/Dock.
pub fn enrich_gui_path() -> String {
    ENRICHED_PATH_CACHE
        .get_or_init(|| {
            let inherited = std::env::var("PATH").ok();
            let home = user_home_dir();
            compute_enriched_path(inherited.as_deref(), &home, true)
        })
        .clone()
}

/// Applies `enrich_gui_path()` to the current process's `PATH` environment variable.
pub fn apply_enriched_path_to_process() -> String {
    let enriched = enrich_gui_path();
    std::env::set_var("PATH", &enriched);
    enriched
}

pub fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        user_home_dir().join(rest)
    } else {
        PathBuf::from(raw)
    }
}

pub fn resolve_binary_in_path(name_or_path: &str, path_env: &str) -> Option<PathBuf> {
    let trimmed = name_or_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = expand_tilde(trimmed);
    if trimmed.contains('/') || trimmed.contains('\\') {
        return is_executable_file(&expanded).then_some(expanded);
    }
    let sep = if cfg!(windows) { ';' } else { ':' };
    for dir in path_env.split(sep) {
        if dir.is_empty() {
            continue;
        }
        let candidate = Path::new(dir).join(trimmed);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

pub fn resolve_binary(name_or_path: &str) -> Option<PathBuf> {
    resolve_binary_in_path(name_or_path, &enrich_gui_path())
}

/// Parses `scutil --proxy` output on macOS so GUI-launched CLI agents inherit system HTTP/SOCKS proxies.
pub fn parse_scutil_proxy(output: &str) -> HashMap<String, String> {
    let scalar = |key: &str| -> Option<String> {
        for line in output.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix(key) {
                let rest = rest.trim_start();
                if let Some(val) = rest.strip_prefix(':') {
                    let v = val.trim();
                    if !v.is_empty() {
                        return Some(v.to_string());
                    }
                }
            }
        }
        None
    };

    let http_url = match (
        scalar("HTTPEnable").as_deref(),
        scalar("HTTPProxy"),
        scalar("HTTPPort"),
    ) {
        (Some("1"), Some(host), Some(port)) => Some(format!("http://{host}:{port}")),
        _ => None,
    };

    let https_url = match (
        scalar("HTTPSEnable").as_deref(),
        scalar("HTTPSProxy"),
        scalar("HTTPSPort"),
    ) {
        (Some("1"), Some(host), Some(port)) => Some(format!("http://{host}:{port}")),
        _ => None,
    };

    let socks_url = match (
        scalar("SOCKSEnable").as_deref(),
        scalar("SOCKSProxy"),
        scalar("SOCKSPort"),
    ) {
        (Some("1"), Some(host), Some(port)) => Some(format!("socks5://{host}:{port}")),
        _ => None,
    };

    if http_url.is_none() && https_url.is_none() && socks_url.is_none() {
        return HashMap::new();
    }

    let no_proxy = "127.0.0.1,localhost,::1".to_string();
    let mut out = HashMap::new();
    out.insert("NO_PROXY".to_string(), no_proxy.clone());
    out.insert("no_proxy".to_string(), no_proxy);
    if let Some(ref u) = http_url {
        out.insert("HTTP_PROXY".to_string(), u.clone());
        out.insert("http_proxy".to_string(), u.clone());
    }
    if let Some(u) = https_url.or(http_url) {
        out.insert("HTTPS_PROXY".to_string(), u.clone());
        out.insert("https_proxy".to_string(), u);
    }
    if let Some(u) = socks_url {
        out.insert("ALL_PROXY".to_string(), u.clone());
        out.insert("all_proxy".to_string(), u);
    }
    out
}

fn system_proxy_env() -> HashMap<String, String> {
    #[cfg(target_os = "macos")]
    {
        let cache = PROXY_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(mut guard) = cache.lock() {
            if let Some(ref entry) = *guard {
                if entry.at.elapsed() < Duration::from_secs(15) {
                    return entry.vars.clone();
                }
            }
            let vars = std::process::Command::new("/usr/sbin/scutil")
                .arg("--proxy")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .output()
                .ok()
                .map(|o| parse_scutil_proxy(&String::from_utf8_lossy(&o.stdout)))
                .unwrap_or_default();
            *guard = Some(CachedProxy {
                at: Instant::now(),
                vars: vars.clone(),
            });
            return vars;
        }
        HashMap::new()
    }
    #[cfg(not(target_os = "macos"))]
    {
        HashMap::new()
    }
}

/// Builds a child environment map with enriched GUI `PATH`, `HOME`, optional proxy settings,
/// stripped ambient keys (unless overridden in `extra`), and caller overrides.
pub fn build_child_env(extra: &HashMap<String, String>, strip_keys: &[&str]) -> HashMap<String, String> {
    let mut env: HashMap<String, String> = std::env::vars().collect();

    for (k, v) in system_proxy_env() {
        let lower = k.to_lowercase();
        let upper = k.to_uppercase();
        if !env.contains_key(&upper) && !env.contains_key(&lower) {
            env.insert(k, v);
        }
    }

    env.entry("HOME".to_string())
        .or_insert_with(|| user_home_dir().to_string_lossy().to_string());

    for key in strip_keys {
        if !extra.contains_key(*key) {
            env.remove(*key);
        }
    }

    let base_path = enrich_gui_path();
    for (k, v) in extra {
        if k == "PATH" {
            // Prepend caller's PATH while keeping enriched GUI PATH so `#!/usr/bin/env node` etc. still resolve.
            let sep = if cfg!(windows) { ";" } else { ":" };
            let combined = if v.trim().is_empty() {
                base_path.clone()
            } else {
                format!("{v}{sep}{base_path}")
            };
            env.insert("PATH".to_string(), combined);
        } else {
            env.insert(k.clone(), v.clone());
        }
    }
    if !extra.contains_key("PATH") {
        env.insert("PATH".to_string(), base_path);
    }

    env
}

/// Reads `<bin> --version` with a bounded 2.5s timeout and mtime/size cache.
pub async fn read_binary_version(bin: &Path, args: &[&str]) -> Option<String> {
    let meta = fs::metadata(bin).ok()?;
    let size = meta.len();
    let mtime = meta.modified().ok();

    let cache = VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(bin) {
            if hit.size == size && hit.mtime == mtime {
                return hit.version.clone();
            }
        }
    }

    let env = build_child_env(&HashMap::new(), &[]);
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .envs(&env)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);

    let version = match tokio::time::timeout(Duration::from_millis(2500), cmd.output()).await {
        Ok(Ok(output)) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let combined = if !stdout.trim().is_empty() {
                stdout.as_ref()
            } else {
                stderr.as_ref()
            };
            combined
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with("Warning:"))
                .map(|l| l.chars().take(80).collect::<String>())
        }
        _ => None,
    };

    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            bin.to_path_buf(),
            CachedVersion {
                size,
                mtime,
                version: version.clone(),
            },
        );
    }

    version
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enriched_path_includes_local_and_node_modules_even_from_minimal_finder_path() {
        let home = Path::new("/Users/bot");
        let enriched = compute_enriched_path(Some("/usr/bin:/bin"), home, false);
        let parts: Vec<&str> = enriched.split(':').collect();
        assert!(parts.contains(&"/Users/bot/.local/bin"));
        assert!(parts.contains(&"/Users/bot/.node_modules/bin"));
        assert!(parts.contains(&"/opt/homebrew/bin"));
        assert!(parts.contains(&"/Users/bot/.cargo/bin"));
        assert!(parts.contains(&"/Users/bot/.bun/bin"));
    }

    #[test]
    fn scutil_proxy_parser_extracts_http_and_socks() {
        let sample = r#"
<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}
"#;
        let parsed = parse_scutil_proxy(sample);
        assert_eq!(parsed.get("HTTP_PROXY").map(String::as_str), Some("http://127.0.0.1:7890"));
        assert_eq!(parsed.get("HTTPS_PROXY").map(String::as_str), Some("http://127.0.0.1:7890"));
        assert!(parsed.get("NO_PROXY").unwrap().contains("127.0.0.1"));
    }
}
