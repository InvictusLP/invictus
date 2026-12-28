use invictus_db::market;
use postgres::{Client, Config, NoTls, Row, types::Type};
use std::{
    io::{BufRead, BufReader},
    process::{Command, Stdio},
};
type Test = Result<(), Box<dyn std::error::Error>>;
const VECTORS: &str = include_str!("fixtures/vectors.json");

fn connect(url: &str, role: &str) -> Result<Client, postgres::Error> {
    let mut client = url
        .parse::<Config>()?
        .options(&format!("-c role={role}"))
        .connect(NoTls)?;
    assert_eq!(
        client
            .query_one("SELECT current_user::text", &[])?
            .try_get::<_, String>(0)?,
        role
    );
    Ok(client)
}

// Compare every field, including SQL nulls, without parsing decimal strings as numbers.
fn compare(db: &mut Client, key: &str, rows: Vec<Row>) -> Test {
    let expected = db.query(
        "SELECT array_agg(k ORDER BY k), array_agg(v ORDER BY k)
 FROM jsonb_array_elements($1::text::jsonb -> $2::text) WITH ORDINALITY a(item,n),
 LATERAL jsonb_each_text(item) e(k,v) GROUP BY n ORDER BY n",
        &[&VECTORS, &key],
    )?;
    assert_eq!(rows.len(), expected.len(), "{key}");
    for (row, want) in rows.iter().zip(expected) {
        let keys: Vec<String> = want.try_get(0)?;
        let values: Vec<Option<String>> = want.try_get(1)?;
        assert_eq!(row.len(), keys.len());
        for (k, v) in keys.iter().zip(values) {
            let value = if row
                .columns()
                .iter()
                .any(|c| c.name() == k && c.type_() == &Type::INT4)
            {
                row.try_get::<_, Option<i32>>(k.as_str())?
                    .map(|n| n.to_string())
            } else {
                row.try_get::<_, Option<String>>(k.as_str())?
            };
            assert_eq!(value, v, "{key}.{k}");
        }
    }
    Ok(())
}
#[test]
fn parity() -> Test {
    let mut node = Command::new("node")
        .arg("tests/fixtures/generate.mjs")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut url = String::new();
    BufReader::new(node.stdout.take().ok_or("missing pipe")?).read_line(&mut url)?;
    let url = url.trim();
    if url.is_empty() {
        node.wait()?;
        return Err("database setup failed".into());
    }
    let mut worker = connect(url, "worker")?;
    let mut api = connect(url, "api")?;
    let ids = [1, 2, 99];
    let targets = market::read_pool_targets(&mut worker, &ids)?;
    compare(&mut worker, "targets", targets)?;
    let uncovered = market::read_uncovered_pools(&mut worker, &ids)?;
    compare(&mut worker, "uncovered", uncovered)?;
    assert!(market::read_pool_targets(&mut worker, &[])?.is_empty());
    let chains: Vec<String> = worker
        .query_one(
            "SELECT ARRAY(SELECT jsonb_array_elements_text($1::text::jsonb->'chains'))",
            &[&VECTORS],
        )?
        .try_get(0)?;
    assert_eq!(market::read_enabled_chains(&mut worker)?, chains);
    assert!(market::find_pool(&mut api, "eip155:1", "test", "test", "first", &[1; 20])?.is_some());
    assert!(market::search(&mut api, market::Search::Symbol("_%'"), 2)?.is_empty());
    drop(api);
    drop(worker);
    assert!(node.wait()?.success());
    Ok(())
}
