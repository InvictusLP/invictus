//! A request's path and query, parsed once at the boundary against the contract's rules. Every broken rule is named in
//! the refusal with the code and message the contract's own schemas give, and the parsed input has its defaults filled.
use std::{borrow::Cow, collections::BTreeMap};

use invictus_carbon_events::Int;
use serde_json::{Map, Value};

use super::{
    CHAINS,
    http::{Issue, MAX_ERRORS, Problem},
    measurement::is_decimal,
    ratio,
};

const MAX_QUERY_BYTES: usize = 8_192;
const MAX_LIST: usize = 32;
pub(super) const MAX_DECIMAL: usize = 80;
/// `Number.MAX_SAFE_INTEGER`
pub(super) const SAFE_INTEGER: i64 = 9_007_199_254_740_991;

pub(super) struct Input {
    part: &'static str,
    given: BTreeMap<String, Vec<String>>,
    names: Vec<String>,
    parsed: Map<String, Value>,
    errors: Vec<Issue>,
}

pub(super) fn length(text: &str) -> usize {
    // The contract counts code points, not UTF-16 units.
    text.chars().count()
}

pub(super) fn cut(text: String, max: usize) -> String {
    if text.chars().count() > max {
        text.chars().take(max).collect()
    } else {
        text
    }
}

/// `Number(text)` for the forms a query uses: decimal text, blank as zero.
fn number(text: &str) -> Option<f64> {
    let text = text.trim();
    if text.is_empty() {
        return Some(0.0);
    }
    let plain = text
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+' | b'e' | b'E'));
    text.parse()
        .ok()
        .filter(|value: &f64| plain && value.is_finite())
}

/// `^-?\d{1,18}(\.\d{1,6})?$`: one end of a range filter.
fn is_bound(text: &str) -> bool {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let digits = |part: &str, max: usize| {
        (1..=max).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit())
    };
    match unsigned.split_once('.') {
        Some((whole, fraction)) => digits(whole, 18) && digits(fraction, 6),
        None => digits(unsigned, 18),
    }
}

/// `^[a-z0-9][a-z0-9-]{0,31}$`
fn is_slug(text: &str) -> bool {
    (1..=32).contains(&text.len())
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub(super) fn expected(options: &[&str]) -> String {
    if let [only] = options {
        return format!("Invalid input: expected \"{only}\"");
    }
    let quoted: Vec<String> = options.iter().map(|o| format!("\"{o}\"")).collect();
    format!("Invalid option: expected one of {}", quoted.join("|"))
}

/// The rules a number breaks that must be whole and within bounds.
pub(super) fn whole_issues(value: f64, min: i64, max: i64) -> Vec<(&'static str, String)> {
    if value.fract() != 0.0 {
        let message = "Invalid input: expected int, received number";
        return vec![("invalid_type", message.to_owned())];
    }
    let mut issues = Vec::new();
    // A number no JavaScript integer holds exactly breaks that rule and its own bound.
    let bounds = [("int", -SAFE_INTEGER, SAFE_INTEGER), ("number", min, max)];
    for (kind, min, max) in bounds {
        if value < min as f64 {
            let message = format!("Too small: expected {kind} to be >={min}");
            issues.push(("too_small", message));
        } else if value > max as f64 && (kind == "int" || max < SAFE_INTEGER) {
            let message = format!("Too big: expected {kind} to be <={max}");
            issues.push(("too_big", message));
        }
    }
    issues
}

impl Input {
    pub(super) fn query(raw: Option<&str>) -> Result<Self, Problem> {
        let raw = raw.unwrap_or_default();
        let mut input = Self::empty("query");
        if raw.len() > MAX_QUERY_BYTES {
            input.refuse("", "too_big", "Too big: the query is too long");
            return Err(Problem::invalid(input.errors));
        }
        for (name, value) in url::form_urlencoded::parse(raw.as_bytes()) {
            let values = input.given.entry(name.to_string()).or_default();
            if values.is_empty() {
                input.names.push(name.into_owned());
            }
            values.push(value.into_owned());
        }
        Ok(input)
    }

    pub(super) fn path(params: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut input = Self::empty("path");
        for (name, value) in params {
            input.given.insert(name, vec![value]);
        }
        input
    }

    fn empty(part: &'static str) -> Self {
        Self {
            part,
            given: BTreeMap::new(),
            names: Vec::new(),
            parsed: Map::new(),
            errors: Vec::new(),
        }
    }

    fn refuse(&mut self, name: &str, code: &'static str, message: impl Into<String>) {
        let field = if name.is_empty() {
            self.part.to_owned()
        } else {
            format!("{}.{name}", self.part)
        };
        self.errors.push(Issue {
            field: cut(field, 200),
            code,
            message: cut(message.into(), 200),
        });
    }

    fn take(&mut self, name: &str) -> Option<Vec<String>> {
        self.names.retain(|given| given != name);
        self.given.remove(name)
    }

    /// The one text of a field the contract requires.
    fn required(&mut self, name: &str) -> Option<String> {
        if self.given.contains_key(name) {
            return self.one(name, "string");
        }
        let message = "Invalid input: expected string, received undefined";
        self.refuse(name, "invalid_type", message);
        None
    }

    /// Required exact decimal text.
    pub(super) fn decimal(&mut self, name: &str) -> Option<String> {
        let value = self.required(name)?;
        let long = length(&value) > MAX_DECIMAL;
        if long {
            let message = format!("Too big: expected string to have <={MAX_DECIMAL} characters");
            self.refuse(name, "too_big", message);
        }
        if !is_decimal(&value) {
            self.refuse(name, "invalid_format", "not a decimal string");
        } else if !long {
            self.parsed.insert(name.to_owned(), value.clone().into());
            return Some(value);
        }
        None
    }

    /// A required token amount in base units, a uint256 as integer text.
    pub(super) fn units(&mut self, name: &str) -> Option<Int> {
        let text = self.required(name)?;
        let shaped = matches!(text.as_bytes(), [b'0'] | [b'1'..=b'9', ..])
            && text.len() <= 78
            && text.bytes().all(|b| b.is_ascii_digit());
        let value = Some(&text)
            .filter(|_| shaped)
            .and_then(|text| ratio::units(text).ok());
        if !shaped {
            self.refuse(name, "invalid_format", "not base units");
        }
        if value.is_none() {
            self.refuse(name, "custom", "exceeds uint256");
        } else {
            self.parsed.insert(name.to_owned(), text.into());
        }
        value
    }

    /// `auto`, the default, as `None`; else a percent as exact decimal text.
    pub(super) fn slippage(&mut self, name: &str) -> Option<String> {
        match self.given.get(name).map(Vec::as_slice) {
            Some([one]) if one != "auto" => return self.decimal(name),
            Some([_, _, ..]) => self.refuse(name, "invalid_union", "Invalid input"),
            _ => {
                self.parsed.insert(name.to_owned(), "auto".into());
            }
        }
        self.take(name);
        None
    }

    /// The one text given for `name`; a repeated name is a list, which no field of the contract takes.
    fn one(&mut self, name: &str, kind: &str) -> Option<String> {
        let mut values = self.take(name)?;
        if values.len() == 1 {
            return values.pop();
        }
        self.refuse(
            name,
            "invalid_type",
            format!("Invalid input: expected {kind}, received array"),
        );
        None
    }

    pub(super) fn choice(
        &mut self,
        name: &str,
        options: &[&'static str],
        default: Option<&'static str>,
    ) -> Option<&'static str> {
        let given = self.take(name);
        let found = match given.as_deref() {
            None => default,
            Some([one]) => options.iter().copied().find(|option| option == one),
            Some(_) => None,
        };
        match found {
            Some(value) => {
                self.parsed.insert(name.to_owned(), value.into());
            }
            None if given.is_none() => {}
            None => self.refuse(name, "invalid_value", expected(options)),
        }
        found
    }

    /// `choice` of a field the contract requires.
    pub(super) fn required_choice(
        &mut self,
        name: &str,
        options: &[&'static str],
    ) -> Option<&'static str> {
        if !self.given.contains_key(name) {
            self.refuse(name, "invalid_value", expected(options));
            return None;
        }
        self.choice(name, options, None)
    }

    /// The chain a required `chain` names, as its slug and CAIP-2 id.
    pub(super) fn chain(&mut self) -> Option<(&'static str, &'static str)> {
        let slug = self.required_choice("chain", &CHAINS.map(|(slug, _)| slug))?;
        CHAINS.into_iter().find(|&(name, _)| name == slug)
    }

    /// The chain an optional `chain` names, as its CAIP-2 id.
    pub(super) fn some_chain(&mut self) -> Option<&'static str> {
        let slug = self.choice("chain", &CHAINS.map(|(slug, _)| slug), None)?;
        super::chain_id(slug)
    }

    pub(super) fn text(
        &mut self,
        name: &str,
        min: usize,
        max: usize,
        default: Option<&str>,
    ) -> Option<String> {
        if !self.given.contains_key(name) {
            let value = default?.to_owned();
            self.parsed.insert(name.to_owned(), value.clone().into());
            return Some(value);
        }
        self.bounded(name, min, max)
    }

    /// `text` of a field the contract requires.
    pub(super) fn required_text(&mut self, name: &str, min: usize, max: usize) -> Option<String> {
        if self.given.contains_key(name) {
            return self.bounded(name, min, max);
        }
        self.required(name)
    }

    fn bounded(&mut self, name: &str, min: usize, max: usize) -> Option<String> {
        let value = self.one(name, "string")?;
        if length(&value) > max {
            self.refuse(
                name,
                "too_big",
                format!("Too big: expected string to have <={max} characters"),
            );
        } else if length(&value) < min {
            self.refuse(
                name,
                "too_small",
                format!("Too small: expected string to have >={min} characters"),
            );
        } else {
            self.parsed.insert(name.to_owned(), value.clone().into());
        }
        Some(value)
    }

    pub(super) fn integer(&mut self, name: &str, min: i64, max: i64, default: i64) -> i64 {
        if !self.given.contains_key(name) {
            self.parsed.insert(name.to_owned(), default.into());
            return default;
        }
        self.whole(name, min, max).unwrap_or(default)
    }

    /// A whole number that has no default: `None` when it is left out or refused.
    pub(super) fn whole(&mut self, name: &str, min: i64, max: i64) -> Option<i64> {
        let given = self.take(name)?;
        let value = match given.as_slice() {
            [one] => number(one),
            _ => None,
        };
        let Some(value) = value else {
            self.refuse(
                name,
                "invalid_type",
                "Invalid input: expected number, received NaN",
            );
            return None;
        };
        let issues = whole_issues(value, min, max);
        let held = issues.is_empty();
        for (code, message) in issues {
            self.refuse(name, code, message);
        }
        if held {
            self.parsed.insert(name.to_owned(), (value as i64).into());
            return Some(value as i64);
        }
        None
    }

    pub(super) fn has(&self, name: &str) -> bool {
        self.given.contains_key(name)
    }

    /// Required text that passes `test`.
    pub(super) fn matching(
        &mut self,
        name: &str,
        test: fn(&str) -> bool,
        message: &'static str,
    ) -> Option<String> {
        let value = self.required(name)?;
        if !test(&value) {
            self.refuse(name, "invalid_format", message);
            return None;
        }
        self.parsed.insert(name.to_owned(), value.clone().into());
        Some(value)
    }

    /// An optional `type:id`, its type one of `kinds`.
    pub(super) fn subject(
        &mut self,
        name: &str,
        kinds: &[&str],
        min: usize,
        max: usize,
    ) -> Option<(String, String)> {
        let value = self.text(name, min, max, None)?;
        let named = value.split_once(':').filter(|(kind, id)| {
            let ends_line = |c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}');
            kinds.contains(kind) && !id.is_empty() && !id.contains(ends_line)
        });
        if named.is_none() {
            let kinds = kinds.join("|");
            let message = format!("Invalid string: must match pattern /^({kinds}):.+$/");
            self.refuse(name, "invalid_format", message);
        }
        named.map(|(kind, id)| (kind.to_owned(), id.to_owned()))
    }

    /// One end of a range filter, as exact decimal text.
    pub(super) fn bound(&mut self, name: &str) -> Option<String> {
        let value = self.one(name, "string")?;
        if !is_bound(&value) {
            self.refuse(
                name,
                "invalid_format",
                r"Invalid string: must match pattern /^-?\d{1,18}(\.\d{1,6})?$/",
            );
            return None;
        }
        self.parsed.insert(name.to_owned(), value.clone().into());
        Some(value)
    }

    /// A comma-separated list of `options`, or of slugs when there is no fixed set.
    pub(super) fn list(&mut self, name: &str, options: Option<&[&str]>) -> Option<Vec<String>> {
        let value = self.one(name, "string")?;
        let items: Vec<String> = value
            .split(',')
            .filter(|item| !item.is_empty())
            .map(str::to_owned)
            .collect();
        let before = self.errors.len();
        for (at, item) in items.iter().enumerate() {
            let refused: Option<(&'static str, Cow<'_, str>)> = match options {
                Some(options) if !options.contains(&item.as_str()) => {
                    Some(("invalid_value", expected(options).into()))
                }
                None if !is_slug(item) => Some((
                    "invalid_format",
                    "Invalid string: must match pattern /^[a-z0-9][a-z0-9-]{0,31}$/".into(),
                )),
                _ => None,
            };
            if let Some((code, message)) = refused {
                self.refuse(&format!("{name}.{at}"), code, message);
            }
        }
        if items.len() > MAX_LIST {
            self.refuse(
                name,
                "too_big",
                format!("Too big: expected array to have <={MAX_LIST} items"),
            );
        }
        if self.errors.len() > before {
            return None;
        }
        self.parsed.insert(name.to_owned(), items.clone().into());
        Some(items)
    }

    /// The parsed part, or the refusal that names every broken rule. A name nothing asked for is refused.
    pub(super) fn finish(mut self) -> Result<Value, Problem> {
        if !self.names.is_empty() {
            let names: Vec<String> = self.names.iter().map(|n| format!("\"{n}\"")).collect();
            let plural = if names.len() == 1 { "" } else { "s" };
            self.refuse(
                "",
                "unrecognized_keys",
                format!("Unrecognized key{plural}: {}", names.join(", ")),
            );
        }
        if self.errors.is_empty() {
            return Ok(Value::Object(self.parsed));
        }
        self.errors.truncate(MAX_ERRORS);
        Err(Problem::invalid(self.errors))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn query(raw: &str) -> Input {
        Input::query(Some(raw)).unwrap()
    }

    #[test]
    fn a_valid_query_has_its_defaults_and_nothing_left_out_is_invented() {
        let mut input = query("limit=5&minTvlUsd=-1.5&tags=new,,rwa");
        assert_eq!(input.integer("limit", 1, 100, 25), 5);
        assert_eq!(
            input.choice("sort", &["tvl", "age"], Some("tvl")),
            Some("tvl")
        );
        assert_eq!(input.some_chain(), None);
        assert_eq!(input.bound("minTvlUsd").as_deref(), Some("-1.5"));
        assert_eq!(
            input.list("tags", Some(&["new", "rwa"])),
            Some(vec!["new".to_owned(), "rwa".to_owned()])
        );
        assert_eq!(
            input.finish(),
            Ok(json!({"limit":5,"sort":"tvl","minTvlUsd":"-1.5","tags":["new","rwa"]}))
        );
    }

    #[test]
    fn every_broken_rule_refuses() {
        for raw in [
            "limit=0",
            "limit=101",
            "limit=1.5",
            "limit=abc",
            "limit=inf",
            "limit=1&limit=2",
            "limit=",
        ] {
            let mut input = query(raw);
            input.integer("limit", 1, 100, 25);
            assert!(input.finish().is_err(), "{raw}");
        }
        for raw in ["b=1.", "b=.5", "b=1e3", "b=1.1234567", "b=1&b=2", "b="] {
            let mut input = query(raw);
            assert_eq!(input.bound("b"), None);
            assert!(input.finish().is_err(), "{raw}");
        }
        for raw in ["l=A", "l=-a", "l=a_b"] {
            let mut input = query(raw);
            assert_eq!(input.list("l", None), None);
            assert!(input.finish().is_err(), "{raw}");
        }
        assert!(query("unknown=1").finish().is_err());
        assert!(Input::query(Some(&"a".repeat(MAX_QUERY_BYTES + 1))).is_err());
    }
}
