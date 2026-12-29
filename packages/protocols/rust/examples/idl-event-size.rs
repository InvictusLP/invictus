use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::{Variant, decode};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, env, fs, path::Path, process::ExitCode};

const DISCRIMINATOR_BYTES: usize = 8;
type Definitions<'a> = BTreeMap<&'a str, &'a Value>;

fn wire_size(ty: &Value, defs: &Definitions<'_>, depth: u8) -> Option<usize> {
    if depth == 32 {
        return None;
    }
    if let Some(primitive) = ty.as_str() {
        return match primitive {
            "bool" | "i8" | "u8" => Some(1),
            "i16" | "u16" => Some(2),
            "i32" | "u32" => Some(4),
            "i64" | "u64" => Some(8),
            "i128" | "u128" => Some(16),
            "pubkey" | "publicKey" => Some(32),
            _ => None,
        };
    }
    let object = ty.as_object()?;
    if object.len() != 1 {
        return None;
    }
    if let Some(array) = object.get("array") {
        let [element, count] = array.as_array()?.as_slice() else {
            return None;
        };
        return wire_size(element, defs, depth + 1)?
            .checked_mul(usize::try_from(count.as_u64()?).ok()?);
    }
    let defined = object.get("defined")?;
    let name = defined.as_str().or_else(|| {
        (defined.as_object()?.len() == 1)
            .then(|| defined.get("name")?.as_str())
            .flatten()
    })?;
    struct_size(defs.get(name)?, defs, depth + 1)
}

fn struct_size(ty: &Value, defs: &Definitions<'_>, depth: u8) -> Option<usize> {
    // The enrolled events contain no enums or variable-length fields. Such
    // layouts need explicit review; an enum may carry a nontrivial payload.
    if ty.get("kind")?.as_str()? != "struct" {
        return None;
    }
    ty.get("fields")?
        .as_array()?
        .iter()
        .try_fold(0usize, |size, field| {
            size.checked_add(wire_size(field.get("type")?, defs, depth)?)
        })
}

fn event_size(idl: &Value, event: &str) -> Result<usize, &'static str> {
    let mut events = idl
        .get("events")
        .and_then(Value::as_array)
        .ok_or("missing event list")?
        .iter()
        .filter(|entry| entry.get("name").and_then(Value::as_str) == Some(event));
    let entry = events.next().ok_or("missing event")?;
    if events.next().is_some() {
        return Err("duplicate event definition");
    }
    let digest = Sha256::digest(format!("event:{event}"));
    if let Some(discriminator) = entry.get("discriminator") {
        let valid = discriminator.as_array().is_some_and(|bytes| {
            bytes.len() == DISCRIMINATOR_BYTES
                && bytes
                    .iter()
                    .zip(digest)
                    .all(|(json, expected)| json.as_u64() == Some(u64::from(expected)))
        });
        if !valid {
            return Err("event discriminator mismatch");
        }
    }

    let mut defs = Definitions::new();
    for def in idl
        .get("types")
        .and_then(Value::as_array)
        .ok_or("missing type list")?
    {
        let name = def
            .get("name")
            .and_then(Value::as_str)
            .ok_or("invalid type name")?;
        let ty = def.get("type").ok_or("missing type definition")?;
        if defs.insert(name, ty).is_some() {
            return Err("duplicate type definition");
        }
    }
    let def = defs.get(event).ok_or("missing event type")?;
    struct_size(def, &defs, 0)
        .and_then(|size| DISCRIMINATOR_BYTES.checked_add(size))
        .ok_or("unsupported, recursive or overflowing event layout")
}

fn read_json(path: &Path) -> Result<Value, &'static str> {
    let bytes = fs::read(path).map_err(|_| "cannot read JSON source")?;
    serde_json::from_slice(&bytes).map_err(|_| "invalid JSON source")
}

fn read_size(path: &Path, event: &str) -> Result<usize, &'static str> {
    event_size(&read_json(path)?, event)
}

fn check_recorded(root: &Path) -> Result<(), String> {
    let cases = [
        (
            Variant::Dlmm,
            "meteora/idl/dlmm",
            "Swap2Evt",
            "meteora-dlmm-swaps",
        ),
        (
            Variant::Damm,
            "meteora/idl/damm-v2",
            "EvtSwap2",
            "meteora-damm-swaps",
        ),
        (
            Variant::Clmm,
            "raydium/idl/clmm",
            "SwapEvent",
            "raydium-clmm-swaps",
        ),
        (
            Variant::Cpmm,
            "raydium/idl/cpmm",
            "SwapEvent",
            "raydium-cpmm-swaps",
        ),
    ];
    let mut verified = 0;
    for (variant, idl, event, fixture) in cases {
        let read =
            |path: String| read_json(&root.join(&path)).map_err(|error| format!("{path}: {error}"));
        let idl = read(format!("src/{idl}.json"))?;
        let fixture = read(format!("tests/fixtures/{fixture}.json"))?;
        verified += verify_replay(variant, &idl, event, &fixture)
            .map_err(|error| format!("{variant:?}: {error}"))?;
    }
    println!("IDL identity, discriminator and Rust decoder agree for {verified} recorded events");
    Ok(())
}

fn verify_replay(
    variant: Variant,
    idl: &Value,
    event: &str,
    fixture: &Value,
) -> Result<usize, &'static str> {
    let program = variant.program();
    let program_text = program.to_string();
    if idl.get("address").and_then(Value::as_str) != Some(program_text.as_str()) {
        return Err("IDL program differs from compiled decoder");
    }
    let rows = if let Some(rows) = fixture.as_array() {
        rows
    } else {
        if fixture.get("program").and_then(Value::as_str) != Some(program_text.as_str()) {
            return Err("recorded program differs from IDL");
        }
        fixture
            .get("swaps")
            .and_then(Value::as_array)
            .ok_or("missing recorded swaps")?
    };
    if rows.is_empty() {
        return Err("empty recorded replay");
    }

    let size = event_size(idl, event)?;
    let digest = Sha256::digest(format!("event:{event}"));
    for row in rows {
        let raw = row
            .get("event")
            .and_then(Value::as_str)
            .ok_or("missing recorded event bytes")?;
        let bytes = STANDARD
            .decode(raw)
            .map_err(|_| "invalid recorded base64")?;
        if STANDARD.encode(&bytes) != raw
            || bytes.len() != size
            || bytes[..DISCRIMINATOR_BYTES] != digest[..DISCRIMINATOR_BYTES]
        {
            return Err("recorded bytes do not match the canonical IDL layout");
        }
        decode(variant, program, &bytes).map_err(|_| "compiled decoder rejected the IDL event")?;
    }
    Ok(rows.len())
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if let [flag, root] = args.as_slice()
        && flag == "--check-recorded"
    {
        return match check_recorded(Path::new(root)) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
        };
    }
    let result = if let [path, event] = args.as_slice() {
        event
            .to_str()
            .ok_or("invalid event name")
            .and_then(|event| read_size(Path::new(path), event))
    } else {
        Err("usage: idl-event-size <IDL JSON> <event> | --check-recorded <protocol root>")
    };
    match result {
        Ok(size) => {
            println!("{size}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pinned_idls_and_generated_code_match() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        for line in include_str!("../decoder.sha256").lines() {
            let (expected, path) = line.split_once("  ").unwrap();
            let bytes = std::fs::read(root.join(path)).unwrap();
            let actual = alloy_primitives::hex::encode(Sha256::digest(bytes));
            assert_eq!(actual, expected, "{path}");
        }
        check_recorded(root).unwrap();
    }

    fn fixture(fields: Value) -> Value {
        json!({
            "events": [{"name": "Swap"}],
            "types": [{"name": "Swap", "type": {"kind": "struct", "fields": fields}}]
        })
    }

    #[test]
    fn sizes_nested_fixed_width_fields() {
        let mut idl = fixture(json!([{"type": {"array": [{"defined": {"name": "Item"}}, 3]}}]));
        idl["types"].as_array_mut().unwrap().push(json!({
            "name": "Item", "type": {"kind": "struct", "fields": [{"type": "u16"}, {"type": "bool"}]}
        }));
        let digest = Sha256::digest("event:Swap");
        idl["events"][0]["discriminator"] = json!(&digest[..DISCRIMINATOR_BYTES]);
        assert_eq!(event_size(&idl, "Swap"), Ok(17));
        idl["events"][0]["discriminator"][0] = json!(256);
        assert_eq!(
            event_size(&idl, "Swap"),
            Err("event discriminator mismatch")
        );
    }

    #[test]
    fn refuses_ambiguous_missing_or_dynamic_fields() {
        for field in [
            json!({"vec": "u8"}),
            json!({"defined": "Missing"}),
            json!({"array": ["u128", u64::MAX]}),
            json!({"array":["u8", 1.5]}),
        ] {
            assert!(event_size(&fixture(json!([{"type": field}])), "Swap").is_err());
        }
        assert!(event_size(&fixture(json!([])), "Missing").is_err());
        let mut ambiguous = fixture(json!([]));
        let duplicate = ambiguous["types"][0].clone();
        ambiguous["types"].as_array_mut().unwrap().push(duplicate);
        assert_eq!(
            event_size(&ambiguous, "Swap"),
            Err("duplicate type definition")
        );
    }

    #[test]
    fn refuses_recursion_or_non_struct_events() {
        assert!(event_size(&fixture(json!([{"type": {"defined": "Swap"}}])), "Swap").is_err());
        let mut idl = fixture(json!([]));
        idl["types"][0]["type"] =
            json!({"kind":"enum","variants":[{"name":"Payload","fields":["u64"]}]});
        assert!(event_size(&idl, "Swap").is_err());
    }
}
