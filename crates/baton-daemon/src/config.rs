use std::net::IpAddr;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub host: IpAddr,
    pub port: u16,
    pub data_dir: PathBuf,
    pub voice_bin: PathBuf,
    pub baton_cli_bin: Option<PathBuf>,
}

impl Default for DaemonConfig {
    fn default() -> Self {
        let port = std::env::var("BATON_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(19420);

        let data_dir = std::env::var("BATON_DATA_DIR")
            .ok()
            .map(PathBuf::from)
            .unwrap_or_else(default_data_dir);

        let voice_bin = resolve_voice_bin();
        let baton_cli_bin = resolve_baton_cli_bin();

        Self {
            host: "127.0.0.1".parse().expect("valid loopback ip"),
            port,
            data_dir,
            voice_bin,
            baton_cli_bin,
        }
    }
}

pub fn default_data_dir() -> PathBuf {
    let home = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    home.join(".baton")
}

pub fn resolve_voice_bin() -> PathBuf {
    if let Ok(custom) = std::env::var("BATON_VOICE_BIN") {
        let p = PathBuf::from(custom);
        if !p.as_os_str().is_empty() {
            return p;
        }
    }
    let candidates = [
        PathBuf::from("/Users/bot/code/baton/macos-helper/bin/baton-voice"),
        std::env::current_exe()
            .ok()
            .and_then(|e| e.parent().map(|p| p.join("baton-voice")))
            .unwrap_or_default(),
    ];
    for c in candidates {
        if !c.as_os_str().is_empty() && c.exists() {
            return c;
        }
    }
    PathBuf::from("/Users/bot/code/baton/macos-helper/bin/baton-voice")
}

pub fn resolve_baton_cli_bin() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("BATON_CLI_BIN") {
        let p = PathBuf::from(custom);
        if p.exists() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("baton");
            if sibling.exists() {
                return Some(sibling);
            }
        }
    }
    let fallbacks = [
        PathBuf::from("/Users/bot/code/baton/target/release/baton"),
        PathBuf::from("/Users/bot/code/baton/target/debug/baton"),
    ];
    for f in fallbacks {
        if f.exists() {
            return Some(f);
        }
    }
    None
}

/// Enriches `PATH` for macOS GUI launches so `agy`, `pi`, `node`, `pnpm`, `cargo`, and `git` are always found.
pub fn enriched_path() -> String {
    baton_adapters::enrich_gui_path()
}

pub fn apply_enriched_path() {
    let _ = baton_adapters::apply_enriched_path_to_process();
}
