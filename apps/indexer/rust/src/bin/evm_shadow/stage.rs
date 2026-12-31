use crate::Result;
use invictus_chains::{packet::Anchor, rpc::Source};
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde_json::Value;

const SCOPE: TableDefinition<u8, &str> = TableDefinition::new("scope");
const BLOCKS: TableDefinition<u64, (&str, &str)> = TableDefinition::new("verified");
const MAX_DEPTH: u64 = 3;

pub struct Stage {
    db: Database,
    first: u64,
}

impl Stage {
    pub fn open(path: String, source: &Source, first: u64) -> Result<Self> {
        if !(1..(1 << 53)).contains(&first) {
            return Err("invalid first height".into());
        }
        let db = Database::builder().set_cache_size(32 << 20).create(path)?;
        let scope = format!("v1:{}:{first}", source.scope());
        let tx = db.begin_write()?;
        {
            let mut table = tx.open_table(SCOPE)?;
            if let Some(old) = table.insert(0, scope.as_str())?
                && old.value() != scope
            {
                return Err("different staging scope".into());
            }
            tx.open_table(BLOCKS)?;
        }
        tx.commit()?;
        Ok(Self { db, first })
    }

    // The last key IS the checkpoint. A height, including an authenticated
    // empty block, has exactly one value. No second durable cursor to reconcile.
    pub fn poll(&mut self, source: &Source) -> Result<u64> {
        let head = source.head()?;
        if head < self.first - 1 {
            return Err("head before start parent".into());
        }
        let read = self.db.begin_read()?;
        let blocks = read.open_table(BLOCKS)?;
        let tip = blocks
            .last()?
            .map_or(self.first - 1, |(key, _)| key.value());
        let canonical = find_fork(
            self.first,
            tip,
            head,
            |height| {
                let entry = blocks.get(height)?.ok_or("staging gap")?;
                Ok(serde_json::from_str(entry.value().0)?)
            },
            |height| Ok(source.anchor(height)?),
        )?;
        let height = canonical.number;
        if height < tip {
            if source.anchor(height)? != canonical {
                return Err("unstable fork".into());
            }
            let tx = self.db.begin_write()?;
            {
                let mut table = tx.open_table(BLOCKS)?;
                for orphan in height + 1..=tip {
                    table.remove(orphan)?.ok_or("missing orphan")?;
                }
            }
            tx.commit()?;
            eprintln!("rollback depth={}", tip - height);
        }
        if height == head {
            return Ok(0);
        }
        let (anchor, rows) = source.prove(canonical)?;
        let encoded = serde_json::to_string(&anchor)?;
        let rows = serde_json::to_string(&rows)?;
        let tx = self.db.begin_write()?;
        {
            let mut table = tx.open_table(BLOCKS)?;
            if table.last()?.map_or(self.first - 1, |(key, _)| key.value()) != height
                || anchor.number != height + 1
            {
                return Err("stale checkpoint".into());
            }
            table.insert(anchor.number, (encoded.as_str(), rows.as_str()))?;
        }
        tx.commit()?;
        eprintln!("committed block={}", anchor.number);
        Ok(head - anchor.number)
    }
}

pub fn inspect(path: &str, height: Option<u64>) -> Result<()> {
    let db = Database::open(path)?;
    let read = db.begin_read()?;
    let table = read.open_table(BLOCKS)?;
    let tip = table.last()?.map(|(key, _)| key.value());
    let row = match height.or(tip) {
        Some(h) => table.get(h)?,
        None => None,
    };
    let block = if let Some(entry) = row {
        let (anchor, logs) = entry.value();
        serde_json::json!({"anchor":serde_json::from_str::<Value>(anchor)?,"logs":serde_json::from_str::<Value>(logs)?})
    } else {
        Value::Null
    };
    println!("{}", serde_json::json!({"tip":tip,"block":block}));
    Ok(())
}

fn find_fork(
    first: u64,
    tip: u64,
    head: u64,
    stored: impl Fn(u64) -> Result<Anchor>,
    witness: impl Fn(u64) -> Result<Anchor>,
) -> Result<Anchor> {
    let mut height = head.min(tip);
    if tip - height > MAX_DEPTH {
        return Err("fork too deep".into());
    }
    let mut canonical = witness(height)?;
    // O(depth) witness probes with a hard bound. Verify parent links
    // across probes so mixed branches cannot authorize a rollback.
    while height >= first {
        if stored(height)? == canonical {
            break;
        }
        if tip - height == MAX_DEPTH {
            return Err("fork too deep".into());
        }
        height -= 1;
        let parent = witness(height)?;
        if parent.hash != canonical.parent_hash {
            return Err("unstable fork".into());
        }
        canonical = parent;
    }
    if height == first - 1 && tip >= first && stored(first)?.parent_hash != canonical.hash {
        return Err("fork before start".into());
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn branch(height: u64, common: u64) -> Result<Anchor> {
        let hash = |h| format!("0x{:064x}", if h <= common { h } else { h + 10 });
        Ok(Anchor {
            number: height,
            hash: hash(height).parse()?,
            parent_hash: hash(height - 1).parse()?,
        })
    }

    #[test]
    fn matches_typescript_and_naive_common_prefix() {
        for line in include_str!("../../../tests/fixtures/forks.jsonl").lines() {
            let (head, common, expected): (u64, u64, Value) = serde_json::from_str(line).unwrap();
            let found = find_fork(1, 6, head, |h| branch(h, 6), |h| branch(h, common));
            let actual = match found {
                Ok(a) => serde_json::json!(a.number),
                Err(e) => {
                    assert_eq!(e.to_string(), "fork too deep");
                    serde_json::json!("too-deep")
                }
            };
            assert_eq!(actual, expected, "{line}");
            assert_eq!(
                actual.as_u64(),
                (3..=6).rev().find(|h| *h <= head && *h <= common)
            );
        }
    }

    #[test]
    fn inconsistent_witness_cannot_authorize_rollback() {
        assert_eq!(
            find_fork(
                1,
                6,
                6,
                |h| branch(h, 6),
                |h| branch(h, if h == 6 { 3 } else { 6 })
            )
            .unwrap_err()
            .to_string(),
            "unstable fork"
        );
    }
}
