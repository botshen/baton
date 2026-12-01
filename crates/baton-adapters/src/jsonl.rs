use tokio::io::{AsyncBufRead, AsyncBufReadExt};

/// Strict LF-only (`b'\n'`) JSONL splitter.
///
/// Protocol streams (Pi RPC, ACP JSON-RPC stdio, Claude/Codex/Cursor stream-json)
/// frame records strictly with `\n` (`0x0A`). U+2028 (`\u{2028}`) and U+2029 (`\u{2029}`)
/// are legal unescaped characters inside JSON strings and MUST NEVER split a record.
#[derive(Debug, Default)]
pub struct LfLineSplitter {
    pending: Vec<u8>,
}

impl LfLineSplitter {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    /// Pushes raw bytes into the splitter and returns all complete LF-terminated non-empty lines
    /// (with a single optional trailing `\r` stripped).
    pub fn push_bytes(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        let mut start = 0;
        while let Some(rel_nl) = chunk[start..].iter().position(|&b| b == b'\n') {
            let end = start + rel_nl;
            if self.pending.is_empty() {
                if let Some(line) = decode_clean_line(&chunk[start..end]) {
                    out.push(line);
                }
            } else {
                self.pending.extend_from_slice(&chunk[start..end]);
                if let Some(line) = decode_clean_line(&self.pending) {
                    out.push(line);
                }
                self.pending.clear();
            }
            start = end + 1;
        }
        if start < chunk.len() {
            self.pending.extend_from_slice(&chunk[start..]);
        }
        out
    }

    /// Flushes any trailing non-LF-terminated bytes on EOF.
    pub fn finish(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            return None;
        }
        let line = decode_clean_line(&self.pending);
        self.pending.clear();
        line
    }
}

fn decode_clean_line(raw: &[u8]) -> Option<String> {
    let trimmed_cr = raw.strip_suffix(b"\r").unwrap_or(raw);
    if trimmed_cr.is_empty() || trimmed_cr.iter().all(|b| b.is_ascii_whitespace()) {
        return None;
    }
    Some(String::from_utf8_lossy(trimmed_cr).into_owned())
}

/// Reads the next LF-delimited record from an async buffered reader without splitting on U+2028/U+2029.
/// Returns `Ok(None)` on EOF.
pub async fn read_next_lf_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    scratch: &mut Vec<u8>,
) -> std::io::Result<Option<String>> {
    loop {
        scratch.clear();
        let n = reader.read_until(b'\n', scratch).await?;
        if n == 0 {
            return Ok(None);
        }
        let without_lf = scratch.strip_suffix(b"\n").unwrap_or(scratch.as_slice());
        if let Some(line) = decode_clean_line(without_lf) {
            return Ok(Some(line));
        }
        // Empty/whitespace line: keep reading until next JSONL record or EOF.
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_u2028_and_u2029_inside_json_records() {
        let mut splitter = LfLineSplitter::new();
        let payload = format!(
            "{{\"text\":\"line1\u{2028}line2\u{2029}line3\"}}\r\n{{\"second\":2}}\n"
        );
        // Feed in awkward multi-byte chunks across UTF-8 boundaries!
        let bytes = payload.as_bytes();
        let mut collected = Vec::new();
        for chunk in bytes.chunks(5) {
            collected.extend(splitter.push_bytes(chunk));
        }
        if let Some(last) = splitter.finish() {
            collected.push(last);
        }
        assert_eq!(collected.len(), 2);
        let first: serde_json::Value = serde_json::from_str(&collected[0]).unwrap();
        assert_eq!(first["text"], "line1\u{2028}line2\u{2029}line3");
        let second: serde_json::Value = serde_json::from_str(&collected[1]).unwrap();
        assert_eq!(second["second"], 2);
    }
}
