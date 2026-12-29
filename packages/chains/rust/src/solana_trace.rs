//! Attributes logged swap bytes within a caller-supplied Solana execution trace.
//! This does not authenticate a transaction, a slot, or finality.
use base64::{Engine as _, engine::general_purpose::STANDARD};

const MAX_LINES: usize = 4_096;
const MAX_TRACE_BYTES: usize = 256 * 1024;
const MAX_DEPTH: usize = 64;
const SWAP_EVENT: [u8; 8] = [0x40, 0xc6, 0xcd, 0xe8, 0x26, 0x08, 0x71, 0xe2];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Raydium {
    Cpmm,
    Clmm,
}
impl Raydium {
    const fn swap_size(self) -> usize {
        match self {
            Self::Cpmm => 170,
            Self::Clmm => 221,
        }
    }
    pub const fn program(self) -> &'static str {
        match self {
            Self::Cpmm => "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
            Self::Clmm => "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct SwapBytes {
    pub program: Raydium,
    /// Absolute position in the original log stream, not filtered rank.
    pub log_index: usize,
    pub data: Vec<u8>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum TraceError {
    Budget,
    Truncated,
    Invocation(usize),
    Return(usize),
    UnexpectedData(usize),
    FailedRoot(usize),
    BadData(usize),
    InnerCount,
    InnerOrder(usize),
    Caller(usize),
}

struct Frame<'a> {
    program: &'a str,
    event_start: usize,
    inner_start: usize,
}

fn key(raw: &str) -> bool {
    (32..=44).contains(&raw.len())
        && bs58::decode(raw)
            .onto(&mut [0_u8; 32])
            .is_ok_and(|n| n == 32)
}

struct AttributedLog<'a> {
    program: &'a str,
    index: usize,
    data: &'a str,
}
struct InnerFrame<'a> {
    program: &'a str,
    parent: &'a str,
    index: usize,
    committed: bool,
}
struct Trace<'a> {
    logged: Vec<AttributedLog<'a>>,
    inner: Vec<InnerFrame<'a>>,
}

fn walk<'a>(
    logs: &'a [impl AsRef<str>],
    strict_target: Option<&str>,
) -> Result<Trace<'a>, TraceError> {
    if logs.len() > MAX_LINES {
        return Err(TraceError::Budget);
    }
    let max_depth = if strict_target.is_some() {
        16
    } else {
        MAX_DEPTH
    };
    let mut bytes = 0_usize;
    let mut stack: Vec<Frame<'_>> = Vec::new();
    let mut trace = Trace {
        logged: Vec::new(),
        inner: Vec::new(),
    };
    for (i, raw) in logs.iter().enumerate() {
        let line = raw.as_ref();
        bytes = bytes.checked_add(line.len()).ok_or(TraceError::Budget)?;
        if bytes > MAX_TRACE_BYTES {
            return Err(TraceError::Budget);
        }
        if line == "Log truncated" {
            return Err(TraceError::Truncated);
        }
        // Logs printed by the program are not runtime control records.
        if line.starts_with("Program log: ") {
            continue;
        }
        if line == "Program data:" {
            return Err(TraceError::BadData(i));
        }
        if let Some(data) = line.strip_prefix("Program data: ") {
            let running = stack.last().ok_or(TraceError::UnexpectedData(i))?;
            trace.logged.push(AttributedLog {
                program: running.program,
                index: i,
                data,
            });
            continue;
        }
        if let Some(ret) = line.strip_prefix("Program return: ") {
            let (id, _) = ret.split_once(' ').ok_or(TraceError::Return(i))?;
            if stack.last().map(|frame| frame.program) != Some(id) {
                return Err(TraceError::Return(i));
            }
            continue;
        }
        let Some((id, edge)) = line
            .strip_prefix("Program ")
            .and_then(|raw| raw.split_once(' '))
        else {
            continue;
        };
        if edge.starts_with("invoke") {
            let depth = edge
                .strip_prefix("invoke [")
                .and_then(|s| s.strip_suffix(']'))
                .filter(|s| !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|s| s.parse::<usize>().ok());
            if !key(id) || depth != Some(stack.len() + 1) || stack.len() == max_depth {
                return Err(TraceError::Invocation(i));
            }
            let inner_start = trace.inner.len();
            if let Some(parent) = stack.last() {
                trace.inner.push(InnerFrame {
                    program: id,
                    parent: parent.program,
                    index: i,
                    committed: true,
                });
            }
            stack.push(Frame {
                program: id,
                event_start: trace.logged.len(),
                inner_start,
            });
        } else if edge.starts_with("success") || edge.starts_with("failed") {
            let ok = edge == "success";
            if !ok && !edge.starts_with("failed: ") {
                return Err(TraceError::Return(i));
            }
            let closed = stack
                .pop()
                .filter(|frame| frame.program == id)
                .ok_or(TraceError::Return(i))?;
            if !ok {
                // A failed outer instruction is incompatible with successful metadata.
                if strict_target == Some(id) {
                    return Err(TraceError::Return(i));
                }
                if stack.is_empty() {
                    return Err(TraceError::FailedRoot(i));
                }
                trace.logged.truncate(closed.event_start);
                for frame in &mut trace.inner[closed.inner_start..] {
                    frame.committed = false;
                }
            }
        }
    }
    if !stack.is_empty() {
        return Err(TraceError::Truncated);
    }
    Ok(trace)
}

fn canonical_data(encoded: &str, index: usize) -> Result<Vec<u8>, TraceError> {
    let data = STANDARD
        .decode(encoded)
        .map_err(|_| TraceError::BadData(index))?;
    if STANDARD.encode(&data) != encoded {
        return Err(TraceError::BadData(index));
    }
    Ok(data)
}

/// A normalized transaction must account for every target payload, even an
/// unknown discriminator, and cannot prove a failed target invocation.
pub fn transaction_data(logs: &[String], target: &str) -> Result<Vec<Vec<u8>>, TraceError> {
    if logs.is_empty() {
        return Err(TraceError::Truncated);
    }
    walk(logs, Some(target))?
        .logged
        .into_iter()
        .filter(|log| log.program == target)
        .map(|log| canonical_data(log.data, log.index))
        .collect()
}

/// Extracts Raydium events from successful frames; the two families share the discriminator.
pub fn swaps(
    program: Raydium,
    transaction_failed: bool,
    logs: &[impl AsRef<str>],
) -> Result<Vec<SwapBytes>, TraceError> {
    if transaction_failed {
        return Ok(Vec::new());
    }
    let mut events = Vec::new();
    for log in walk(logs, None)?
        .logged
        .into_iter()
        .filter(|l| l.program == program.program())
    {
        let data = canonical_data(log.data, log.index)?;
        if data.starts_with(&SWAP_EVENT) {
            if data.len() != program.swap_size() {
                return Err(TraceError::BadData(log.index));
            }
            events.push(SwapBytes {
                program,
                log_index: log.index,
                data,
            });
        }
    }
    Ok(events)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Meteora {
    Dlmm,
    DammV2,
}
impl Meteora {
    pub const fn program(self) -> &'static str {
        match self {
            Self::Dlmm => "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
            Self::DammV2 => "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
        }
    }
    const fn selector(self) -> ([u8; 8], usize) {
        match self {
            Self::Dlmm => ([46, 116, 82, 215, 148, 27, 84, 77], 155),
            Self::DammV2 => ([189, 66, 51, 168, 38, 80, 117, 153], 188),
        }
    }
}

pub struct InnerInstruction<'a> {
    pub program: &'a str,
    pub data_base64: &'a str,
}

#[derive(Debug, Eq, PartialEq)]
pub struct CpiSwapBytes {
    pub program: Meteora,
    pub log_index: usize,
    pub inner_index: usize,
    /// Starts at the Anchor event discriminator, without the self-CPI prefix.
    pub data: Vec<u8>,
}

/// Matches the full ordered inner-program stream against execution frames before
/// accepting successful same-program Anchor self-calls. Both streams must have
/// already been attributed to the same transaction by the caller.
pub fn cpi_swaps(
    program: Meteora,
    transaction_failed: bool,
    logs: &[impl AsRef<str>],
    inner: &[InnerInstruction<'_>],
) -> Result<Vec<CpiSwapBytes>, TraceError> {
    if transaction_failed {
        return Ok(Vec::new());
    }
    let archive = walk(logs, None)?;
    if inner.len() != archive.inner.len() {
        return Err(TraceError::InnerCount);
    }
    const EVENT_CPI: [u8; 8] = [0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d];
    let (selector, size) = program.selector();
    let mut candidates = Vec::new();
    let mut total = 0_usize;
    for (inner_index, (ix, frame)) in inner.iter().zip(archive.inner).enumerate() {
        total = total
            .checked_add(ix.data_base64.len())
            .ok_or(TraceError::Budget)?;
        if total > MAX_TRACE_BYTES {
            return Err(TraceError::Budget);
        }
        if ix.program != frame.program {
            return Err(TraceError::InnerOrder(inner_index));
        }
        if frame.program != program.program() || !frame.committed {
            continue;
        }
        let data = canonical_data(ix.data_base64, frame.index)?;
        let Some(event) = data.strip_prefix(&EVENT_CPI) else {
            continue;
        };
        if !event.starts_with(&selector) {
            continue;
        }
        if frame.parent != program.program() {
            return Err(TraceError::Caller(frame.index));
        }
        if event.len() != size {
            return Err(TraceError::BadData(frame.index));
        }
        candidates.push(CpiSwapBytes {
            program,
            log_index: frame.index,
            inner_index,
            data: event.to_vec(),
        });
    }
    Ok(candidates)
}
