//! Recognizes the existing commands without redeeming a code or querying an account.

/// A start-command payload, not an authenticated or redeemable link code.
pub struct LinkCandidate(String);

impl LinkCandidate {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

pub enum Command {
    Status,
    Start,
    Help,
    Link(LinkCandidate),
}

// Match ECMA-262 regex whitespace, not Rust's slightly different Unicode predicate.
fn command_space(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
        '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn command_of(text: &str) -> Option<Command> {
    if text.len() == 8 && text.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Some(Command::Link(LinkCandidate(text.to_ascii_uppercase())));
    }
    let (token, tail) = text.split_once(command_space).unwrap_or((text, ""));
    let token = token.strip_prefix('/')?;
    let verb = match token.split_once('@') {
        Some((verb, bot))
            if !bot.is_empty() && bot.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') =>
        {
            verb
        }
        Some(_) => return None,
        None => token,
    };
    let arg = tail.trim_matches(command_space);
    if arg.is_empty() {
        if verb.eq_ignore_ascii_case("start") {
            return Some(Command::Start);
        }
        if verb.eq_ignore_ascii_case("status") || verb.eq_ignore_ascii_case("menu") {
            return Some(Command::Status);
        }
        if verb.eq_ignore_ascii_case("help") {
            return Some(Command::Help);
        }
    } else if verb.eq_ignore_ascii_case("start")
        && arg.len() == 8
        && arg.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Some(Command::Link(LinkCandidate(arg.to_ascii_uppercase())));
    }
    None
}
