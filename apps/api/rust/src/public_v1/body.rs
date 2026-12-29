//! The JSON body of a write, held to the contract's rules before anything reads it. Every broken rule is named with the
//! code and message the contract's own schemas give, and a key the contract does not know is refused at any depth.
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use super::{
    CHAINS,
    http::{Issue, MAX_ERRORS, Problem},
    input::{MAX_DECIMAL, cut, expected, length, whole_issues},
    measurement::is_decimal,
    ratio,
};

/// What a value must be.
pub(super) enum Shape {
    /// Text of so many characters, counted in code points.
    Text(usize, usize),
    /// Text that passes a test, and the message when it does not.
    Like(fn(&str) -> bool, &'static str),
    Decimal,
    /// A token amount in base units.
    Units,
    Flag,
    True,
    /// A whole number from 0 to this.
    Whole(i64),
    Numbers(&'static [i64]),
    Choice(&'static [&'static str]),
    /// This text, or exact decimal text.
    Or(&'static str),
    Null(&'static Shape),
    List(&'static Shape, usize, usize),
    /// Keys, values and the most entries.
    Map(&'static Shape, &'static Shape, usize),
    Object(&'static [Field]),
    /// An object that refuses an unknown key itself, as the outermost one of a body does.
    Closed(&'static [Field]),
    /// `Closed`, with at least one field.
    Patch(&'static [Field]),
    /// The first of these the value is.
    Either(&'static [Shape]),
    /// A value whose fields also answer to each other, which is asked once each is of its own kind.
    Ruled(&'static Shape, &'static [Rule]),
}

pub(super) struct Rule {
    pub(super) holds: fn(&Value) -> bool,
    /// The field that is named when it does not.
    pub(super) field: &'static str,
    pub(super) message: &'static str,
}

pub(super) struct Field {
    pub(super) name: &'static str,
    is_required: bool,
    shape: Shape,
}

pub(super) const fn required(name: &'static str, shape: Shape) -> Field {
    Field {
        name,
        is_required: true,
        shape,
    }
}

pub(super) const fn optional(name: &'static str, shape: Shape) -> Field {
    Field {
        name,
        is_required: false,
        shape,
    }
}

static SLUGS: [&str; CHAINS.len()] = {
    let mut slugs = [""; CHAINS.len()];
    let mut at = 0;
    while at < slugs.len() {
        slugs[at] = CHAINS[at].0;
        at += 1;
    }
    slugs
};
/// A chain by its slug.
pub(super) const CHAIN: Shape = Shape::Choice(&SLUGS);

#[derive(Default)]
struct Found {
    issues: Vec<Issue>,
    /// Whether a value is of the wrong kind altogether, and not only past a bound.
    is_other: bool,
    unknown: Vec<String>,
}

impl Found {
    fn refuse(&mut self, at: &str, code: &'static str, message: impl Into<String>) {
        self.issues.push(Issue {
            field: cut(at.to_owned(), 200),
            code,
            message: cut(message.into(), 200),
        });
    }

    fn other(&mut self, at: &str, code: &'static str, message: impl Into<String>) {
        self.is_other = true;
        self.refuse(at, code, message);
    }

    fn kind(&mut self, at: &str, expected: &str, value: Option<&Value>) {
        let received = match value {
            None => "undefined",
            Some(Value::Null) => "null",
            Some(Value::Bool(_)) => "boolean",
            Some(Value::Number(_)) => "number",
            Some(Value::String(_)) => "string",
            Some(Value::Array(_)) => "array",
            Some(Value::Object(_)) => "object",
        };
        let message = format!("Invalid input: expected {expected}, received {received}");
        self.other(at, "invalid_type", message);
    }

    fn size(&mut self, at: &str, given: usize, min: usize, max: usize, what: [&str; 2]) {
        let [kind, unit] = what;
        if given > max {
            let message = format!("Too big: expected {kind} to have <={max} {unit}");
            self.refuse(at, "too_big", message);
        } else if given < min {
            let message = format!("Too small: expected {kind} to have >={min} {unit}");
            self.refuse(at, "too_small", message);
        }
    }

    fn text(&mut self, at: &str, shape: &Shape, text: &str) {
        match shape {
            Shape::Text(min, max) => {
                self.size(at, length(text), *min, *max, ["string", "characters"]);
            }
            Shape::Like(test, message) if !test(text) => {
                self.refuse(at, "invalid_format", *message);
            }
            Shape::Decimal => {
                self.size(at, length(text), 0, MAX_DECIMAL, ["string", "characters"]);
                if !is_decimal(text) {
                    self.refuse(at, "invalid_format", "not a decimal string");
                }
            }
            Shape::Units => {
                let digits = text.bytes().all(|b| b.is_ascii_digit());
                let is_shaped = matches!(text.as_bytes(), [b'0'] | [b'1'..=b'9', ..]);
                if !(digits && is_shaped && text.len() <= 78) {
                    self.refuse(at, "invalid_format", "not base units");
                }
                if ratio::units(text).is_err() {
                    self.refuse(at, "custom", "exceeds uint256");
                }
            }
            _ => {}
        }
    }

    fn object(&mut self, at: &str, fields: &[Field], value: Option<&Value>, is_closed: bool) {
        let Some(Value::Object(given)) = value else {
            return self.kind(at, "object", value);
        };
        for field in fields {
            let inner = given.get(field.name);
            if field.is_required || inner.is_some() {
                self.check(&format!("{at}.{}", field.name), &field.shape, inner);
            }
        }
        let unknown = given
            .keys()
            .filter(|name| !fields.iter().any(|field| field.name == *name));
        if !is_closed {
            self.unknown
                .extend(unknown.map(|name| format!("{at}.{name}")));
            return;
        }
        self.strangers(at, unknown);
    }

    fn strangers<'a>(&mut self, at: &str, names: impl Iterator<Item = &'a String>) {
        let names: Vec<_> = names.map(|name| format!("\"{name}\"")).collect();
        if !names.is_empty() {
            let plural = if names.len() == 1 { "" } else { "s" };
            let message = format!("Unrecognized key{plural}: {}", names.join(", "));
            self.refuse(at, "unrecognized_keys", message);
        }
    }

    fn map(&mut self, at: &str, shapes: [&Shape; 2], max: usize, entries: &Map<String, Value>) {
        let [key, item] = shapes;
        let was_other = std::mem::take(&mut self.is_other);
        let (known, unknown): (Vec<_>, Vec<_>) = entries.iter().partition(|(name, _)| {
            let mut named = Self::default();
            named.check(at, key, Some(&Value::String((*name).clone())));
            named.issues.is_empty()
        });
        for (name, one) in &known {
            self.check(&format!("{at}.{name}"), item, Some(one));
        }
        if matches!(key, Shape::Choice(_)) {
            self.strangers(at, unknown.into_iter().map(|(name, _)| name));
        } else {
            for (name, _) in unknown {
                self.other(
                    &format!("{at}.{name}"),
                    "invalid_key",
                    "Invalid key in record",
                );
            }
        }
        if !self.is_other && known.len() > max {
            self.refuse(at, "custom", format!("at most {max} entries"));
        }
        self.is_other |= was_other;
    }

    fn either(&mut self, at: &str, shapes: &[Shape], value: Option<&Value>) {
        let mut near = Vec::new();
        for shape in shapes {
            let mut found = Self::default();
            found.check(at, shape, value);
            if found.issues.is_empty() {
                self.unknown.append(&mut found.unknown);
                return;
            }
            if !found.is_other {
                near.push(found);
            }
        }
        // A value that is plainly one of them, but past a bound, is told that bound.
        match near.as_mut_slice() {
            [only] => self.issues.append(&mut only.issues),
            _ => self.other(at, "invalid_union", "Invalid input"),
        }
    }

    fn check(&mut self, at: &str, shape: &Shape, value: Option<&Value>) {
        match (shape, value) {
            (Shape::Text(..) | Shape::Like(..) | Shape::Decimal | Shape::Units, _) => match value {
                Some(Value::String(text)) => self.text(at, shape, text),
                _ => self.kind(at, "string", value),
            },
            (Shape::Flag, Some(Value::Bool(_))) | (Shape::True, Some(Value::Bool(true))) => {}
            (Shape::Flag, _) => self.kind(at, "boolean", value),
            (Shape::True, _) => self.other(at, "invalid_value", "Invalid input: expected true"),
            (Shape::Whole(max), Some(Value::Number(number))) => {
                for (code, message) in whole_issues(number.as_f64().unwrap_or(f64::MAX), 0, *max) {
                    self.is_other |= code == "invalid_type";
                    self.refuse(at, code, message);
                }
            }
            (Shape::Whole(_), _) => self.kind(at, "number", value),
            (Shape::Numbers(options), _) => {
                let given = value.and_then(Value::as_i64);
                if !given.is_some_and(|given| options.contains(&given)) {
                    let options: Vec<_> = options.iter().map(i64::to_string).collect();
                    let message = format!("Invalid option: expected one of {}", options.join("|"));
                    self.other(at, "invalid_value", message);
                }
            }
            (Shape::Choice(options), _) => {
                let given = value.and_then(Value::as_str);
                if !given.is_some_and(|given| options.contains(&given)) {
                    self.other(at, "invalid_value", expected(options));
                }
            }
            (Shape::Or(word), Some(Value::String(text))) => {
                if text != word {
                    self.text(at, &Shape::Decimal, text);
                }
            }
            (Shape::Or(_), _) => self.other(at, "invalid_union", "Invalid input"),
            (Shape::Null(_), Some(Value::Null)) => {}
            (Shape::Null(inner), _) => self.check(at, inner, value),
            // The items of a list that is too long are not looked at.
            (Shape::List(_, min, max), Some(Value::Array(items))) if items.len() > *max => {
                self.is_other = true;
                self.size(at, items.len(), *min, *max, ["array", "items"]);
            }
            (Shape::List(item, min, max), Some(Value::Array(items))) => {
                for (index, one) in items.iter().enumerate() {
                    self.check(&format!("{at}.{index}"), item, Some(one));
                }
                self.size(at, items.len(), *min, *max, ["array", "items"]);
            }
            (Shape::List(..), _) => self.kind(at, "array", value),
            (Shape::Map(key, item, max), Some(Value::Object(entries))) => {
                self.map(at, [key, item], *max, entries);
            }
            (Shape::Map(..), _) => self.kind(at, "record", value),
            (Shape::Object(fields), _) => self.object(at, fields, value, false),
            (Shape::Closed(fields), _) => self.object(at, fields, value, true),
            (Shape::Patch(fields), _) => {
                self.object(at, fields, value, true);
                if matches!(value, Some(Value::Object(given)) if !fields.iter().any(|field| given.contains_key(field.name)))
                {
                    self.refuse(at, "custom", "nothing to change");
                }
            }
            (Shape::Either(shapes), _) => self.either(at, shapes, value),
            (Shape::Ruled(inner, rules), _) => {
                let was_other = std::mem::take(&mut self.is_other);
                self.check(at, inner, value);
                if let Some(value) = value.filter(|_| !self.is_other) {
                    for rule in rules.iter().filter(|rule| !(rule.holds)(value)) {
                        self.refuse(&format!("{at}.{}", rule.field), "custom", rule.message);
                    }
                }
                self.is_other |= was_other;
            }
        }
    }
}

/// The body when it is what the contract takes, else the refusal that names every broken rule.
pub(super) fn held<'a>(body: Option<&'a Value>, shape: &Shape) -> Result<&'a Value, Problem> {
    let mut found = Found::default();
    found.check("body", shape, body);
    if found.issues.is_empty() {
        for at in std::mem::take(&mut found.unknown) {
            found.refuse(&at, "unrecognized_keys", "Unknown key");
        }
    }
    found.issues.truncate(MAX_ERRORS);
    match body {
        Some(body) if found.issues.is_empty() => Ok(body),
        _ => Err(Problem::invalid(found.issues)),
    }
}

/// `held`, as the type the write reads it into.
pub(super) fn take<T: DeserializeOwned>(body: Option<&Value>, shape: &Shape) -> Result<T, Problem> {
    T::deserialize(held(body, shape)?).map_err(|_| Problem::invalid(Vec::new()))
}

/// The JSON of a request as JavaScript reads it: `1.0` is `1`. `None` for text that is not JSON, or that names an
/// object's prototype.
pub(super) fn read(bytes: &[u8]) -> Option<Value> {
    fn plain(value: &mut Value) -> bool {
        match value {
            Value::Number(number) if !number.is_i64() => {
                let whole = number.as_f64().filter(|value| {
                    value.fract() == 0.0 && value.abs() <= super::input::SAFE_INTEGER as f64
                });
                if let Some(whole) = whole {
                    *value = (whole as i64).into();
                }
                true
            }
            Value::Array(items) => items.iter_mut().all(plain),
            Value::Object(fields) => {
                let prototype = fields
                    .get("constructor")
                    .is_some_and(|value| value.get("prototype").is_some());
                !fields.contains_key("__proto__") && !prototype && fields.values_mut().all(plain)
            }
            _ => true,
        }
    }
    let mut value = serde_json::from_slice(bytes).ok()?;
    plain(&mut value).then_some(value)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const INNER: Shape = Shape::Object(&[required("on", Shape::Flag)]);
    const BODY: Shape = Shape::Closed(&[
        required("at", Shape::Whole(9)),
        optional("inner", Shape::Null(&INNER)),
        optional("map", Shape::Map(&CHAIN, &Shape::Units, 1)),
        optional("gas", Shape::Or("off")),
    ]);
    const EITHER: Shape = Shape::Either(&[
        Shape::Closed(&[required("ids", Shape::List(&Shape::Text(1, 2), 1, 2))]),
        Shape::Closed(&[required("all", Shape::True)]),
    ]);

    fn codes(shape: &Shape, body: &Value) -> Vec<(String, &'static str)> {
        match held(Some(body), shape) {
            Ok(_) => Vec::new(),
            Err(problem) => problem
                .issues()
                .iter()
                .map(|issue| (issue.field.clone(), issue.code))
                .collect(),
        }
    }

    #[test]
    fn a_body_is_held_at_every_depth() {
        for body in [
            json!({"at": 0}),
            json!({"at": 9, "inner": null, "map": {"base": "0"}, "gas": "off"}),
            json!({"at": 9, "inner": {"on": true}, "map": {}, "gas": "1.5"}),
        ] {
            assert_eq!(codes(&BODY, &body), [], "{body}");
        }
        for (body, at, code) in [
            (json!([]), "body", "invalid_type"),
            (json!({}), "body.at", "invalid_type"),
            (json!({"at": "1"}), "body.at", "invalid_type"),
            (json!({"at": 1.5}), "body.at", "invalid_type"),
            (json!({"at": 10}), "body.at", "too_big"),
            (json!({"at": -1}), "body.at", "too_small"),
            (json!({"at": 1, "x": 1}), "body", "unrecognized_keys"),
            (
                json!({"at": 1, "inner": {"on": true, "x": 1}}),
                "body.inner.x",
                "unrecognized_keys",
            ),
            (json!({"at": 1, "gas": 5}), "body.gas", "invalid_union"),
            (json!({"at": 1, "gas": "x"}), "body.gas", "invalid_format"),
            (
                json!({"at": 1, "map": {"doge": "1"}}),
                "body.map",
                "unrecognized_keys",
            ),
            (
                json!({"at": 1, "map": {"base": "1", "arc": "1"}}),
                "body.map",
                "custom",
            ),
        ] {
            assert_eq!(codes(&BODY, &body), [(at.to_owned(), code)], "{body}");
        }
        assert!(held(None, &BODY).is_err());
    }

    #[test]
    fn one_of_two_shapes_names_the_bound_only_of_the_one_it_is() {
        assert_eq!(codes(&EITHER, &json!({"all": true})), []);
        for (body, at, code) in [
            (json!({"ids": []}), "body.ids", "too_small"),
            (json!({"ids": ["abc"]}), "body.ids.0", "too_big"),
            (json!({"ids": ["a"], "x": 1}), "body", "unrecognized_keys"),
            (json!({"ids": [1]}), "body", "invalid_union"),
            (json!({"ids": ["a", "b", "c"]}), "body", "invalid_union"),
            (json!({"all": false}), "body", "invalid_union"),
            (json!({"ids": ["a"], "all": true}), "body", "invalid_union"),
        ] {
            assert_eq!(codes(&EITHER, &body), [(at.to_owned(), code)], "{body}");
        }
    }

    #[test]
    fn json_is_read_as_the_browser_wrote_it() {
        assert_eq!(read(b"{\"a\": [1.0, 1e2]}"), Some(json!({"a": [1, 100]})));
        assert_eq!(read(b"1.5"), Some(json!(1.5)));
        for bad in [
            "",
            "{",
            "{\"a\": 1} x",
            "{\"a\": {\"__proto__\": 1}}",
            "[{\"constructor\": {\"prototype\": 1}}]",
        ] {
            assert_eq!(read(bad.as_bytes()), None, "{bad}");
        }
    }
}
