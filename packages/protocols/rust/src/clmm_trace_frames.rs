//! Bounded runtime log attribution. This is not a transaction or slot verifier.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    UnstableLogs,
    Attribution,
}

struct Active<'a> {
    program: &'a str,
    prior_data: usize,
}

// Recognize malformed whitespace variants so they cannot masquerade as no
// observations. Only the exact runtime prefix is parsed below.
fn resembles_data_marker(line: &str) -> bool {
    let Some(tail) = line.trim_start().strip_prefix("Program") else {
        return false;
    };
    let marker = tail.trim_start();
    tail.len() != marker.len()
        && marker
            .strip_prefix("data")
            .is_some_and(|rest| rest.trim_start().starts_with(':'))
}

pub(super) fn successful_data<'a>(
    logs: &'a [String],
    failed: bool,
    target: &str,
    valid_program: impl Fn(&str) -> bool,
) -> Result<Vec<(usize, &'a str)>, FrameError> {
    const DATA: &str = "Program data:";
    if logs.is_empty() || logs.len() > 2_048 {
        return Err(FrameError::UnstableLogs);
    }
    let mut active: Vec<Active<'_>> = Vec::new();
    let mut data = Vec::new();
    let mut started = false;
    let mut top_failed = false;
    for (index, line) in logs.iter().enumerate() {
        if line.len() > 4_096
            || line.contains(['\r', '\n', '\0'])
            || line.trim_start().starts_with("Log truncated")
        {
            return Err(FrameError::UnstableLogs);
        }

        // A malformed runtime marker is not an ordinary application log or a quiet trace.
        if resembles_data_marker(line) {
            let body = line
                .strip_prefix(DATA)
                .and_then(|s| s.strip_prefix(' '))
                .ok_or(FrameError::UnstableLogs)?;
            let frame = active.last().ok_or(FrameError::Attribution)?;
            if frame.program == target {
                data.push((index, body));
            }
            continue;
        }
        if let Some(return_data) = line.strip_prefix("Program return: ") {
            let (program, bytes) = return_data
                .split_once(' ')
                .ok_or(FrameError::UnstableLogs)?;
            if program.is_empty() || bytes.is_empty() || bytes.contains(char::is_whitespace) {
                return Err(FrameError::UnstableLogs);
            }
            // The runtime labels the active invocation, not the return buffer owner.
            if active.last().map(|frame| frame.program) != Some(program) {
                return Err(FrameError::Attribution);
            }
            continue;
        }
        if line.starts_with("Program return:") {
            return Err(FrameError::UnstableLogs);
        }
        if line.starts_with("Program log:") {
            continue;
        }

        let Some((program, status)) = line
            .strip_prefix("Program ")
            .and_then(|s| s.split_once(' '))
        else {
            continue;
        };
        if let Some(depth) = status
            .strip_prefix("invoke [")
            .and_then(|s| s.strip_suffix(']'))
        {
            if top_failed
                || active.len() == 32
                || depth.starts_with('0')
                || !depth.bytes().all(|b| b.is_ascii_digit())
                || depth.parse::<usize>().ok() != Some(active.len() + 1)
            {
                return Err(FrameError::UnstableLogs);
            }
            if !valid_program(program) {
                return Err(FrameError::Attribution);
            }
            started = true;
            active.push(Active {
                program,
                prior_data: data.len(),
            });
        } else if status == "success" || status.starts_with("failed: ") {
            let frame = active.pop().ok_or(FrameError::UnstableLogs)?;
            if frame.program != program {
                return Err(FrameError::Attribution);
            }
            if status != "success" {
                data.truncate(frame.prior_data);
                if active.is_empty() {
                    top_failed = true;
                }
            }
        } else if status.starts_with("invoke")
            || status.starts_with("success")
            || status.starts_with("failed")
        {
            return Err(FrameError::UnstableLogs);
        }
    }
    if !started || !active.is_empty() || top_failed != failed {
        return Err(FrameError::UnstableLogs);
    }
    if failed {
        data.clear();
    }
    Ok(data)
}
