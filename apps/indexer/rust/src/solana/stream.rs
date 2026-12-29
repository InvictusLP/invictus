//! One confirmed Yellowstone subscription. Only a verified finalized block
//! advances the restart position. The in-memory tip is expendable.
mod block;
mod commit;
#[cfg(test)]
mod tests;
mod wire;
use super::{
    apply::{self, Follower, Outcome, Reads, Settings},
    *,
};
use crate::{rpc::Rpc, store::Error};
use block::Block;
use invictus_protocols::Variant;
use sqlx::{Connection, PgConnection, Row};
use std::time::Duration;
use tokio::time::{Instant, timeout_at};
use wire::{Endpoint, Message};

type Programs = BTreeMap<String, (Variant, i32)>;
fn height(slot: u64) -> Result<i64, Error> {
    slot.try_into().map_err(|_| "invalid slot".into())
}
pub(crate) struct Clock<'a> {
    pub now: &'a dyn Fn() -> u64,
    pub owned: &'a dyn Fn() -> bool,
}
impl Clock<'_> {
    fn check(&self) -> Result<(), Error> {
        if (self.owned)() {
            Ok(())
        } else {
            Err("lost lease".into())
        }
    }
}
pub(crate) struct Window {
    pub slots: u64,
    pub rows: usize,
    pub timeout: Duration,
    pub refresh: Duration,
    pub poll: Duration,
}
struct Writer {
    chain: i16,
    programs: Programs,
    follower: Follower,
    limits: Settings,
    window: Window,
    root: u64,
    root_hash: [u8; 32],
    tip: u64,
    tip_hash: [u8; 32],
    rows: usize,
}
impl Writer {
    async fn load(
        db: &mut PgConnection,
        chain: i16,
        limits: Settings,
        window: Window,
    ) -> Result<Self, Error> {
        let mut programs = Programs::new();
        for (key, row) in register::deployments(db, chain).await? {
            let v = apply::variant(&row.try_get::<String, _>("slug")?)?;
            if v.program().to_string() != key {
                return Err("wrong deployment program".into());
            }
            programs.insert(key, (v, row.try_get(1)?));
        }
        if programs.is_empty() {
            return Err("no Solana deployments".into());
        }
        let mut follower = Follower::new(chain);
        follower.watch(db, limits.cap).await?;
        let saved: Option<(i64, Option<Vec<u8>>)> = sqlx::query_as(
            "SELECT h.finalized_block,b.block_hash::bytea FROM network.heads h
            LEFT JOIN network.blocks b ON b.chain_no=h.chain_no AND b.block_number=h.finalized_block
            WHERE h.chain_no=$1 AND h.finalized_block IS NOT NULL",
        )
        .bind(chain)
        .fetch_optional(&mut *db)
        .await?;
        let (root, root_hash) = match saved {
            Some((h, hash)) => (
                u64::try_from(h).map_err(|_| "invalid root")?,
                hash.and_then(|v| v.try_into().ok())
                    .ok_or("missing root hash")?,
            ),
            None => (0, [0; 32]),
        };
        let tip: Option<i64> =
            sqlx::query_scalar("SELECT max(block_number) FROM network.blocks WHERE chain_no=$1")
                .bind(chain)
                .fetch_one(&mut *db)
                .await?;
        let rows: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM market.swaps WHERE chain_no=$1 AND block_number>$2",
        )
        .bind(chain)
        .bind(height(root)?)
        .fetch_one(db)
        .await?;
        Ok(Self {
            chain,
            programs,
            follower,
            limits,
            window,
            root,
            root_hash,
            tip: tip
                .map(u64::try_from)
                .transpose()
                .map_err(|_| "invalid tip")?
                .unwrap_or(root),
            tip_hash: root_hash,
            rows: rows.try_into().map_err(|_| "invalid row count")?,
        })
    }

    /// Return true only when an already committed confirmed block is canonical.
    async fn confirm(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        slot: u64,
        canonical: [u8; 32],
        stored: (&[u8], &[u8]),
        clock: &Clock<'_>,
    ) -> Result<bool, Error> {
        let (hash, parent) = stored;
        if canonical != hash || parent != self.root_hash {
            self.undo(db, rpc, slot, clock).await?;
            return Ok(false);
        }
        let mut tx = db.begin().await?;
        self.advance(&mut tx, slot, canonical).await?;
        clock.check()?;
        tx.commit().await?;
        self.root = slot;
        self.root_hash = canonical;
        Ok(true)
    }

    async fn reconcile(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut Rpc,
        end: u64,
        clock: &Clock<'_>,
    ) -> Result<(), Error> {
        if end <= self.root {
            return Ok(());
        }
        if self.root == 0 {
            let b = Block::finalized(rpc, end, &self.programs)?;
            return self.write(db, rpc, b, true, clock).await;
        }
        // getBlocks distinguishes skipped slots from missing blocks. Never
        // turn a null getBlock answer into a skipped slot.
        let mut start = self.root + 1;
        while start <= end {
            clock.check()?;
            let stop = end.min(start + self.window.slots - 1);
            let slots = block::produced(rpc, start, stop)?;
            if stop == end && slots.last() != Some(&end) {
                return Err("missing finalized head".into());
            }
            let stored: Vec<(i64, Vec<u8>, Vec<u8>)> = sqlx::query_as(
                "SELECT block_number,block_hash::bytea,parent_hash::bytea FROM network.blocks
                WHERE chain_no=$1 AND block_number BETWEEN $2 AND $3 ORDER BY block_number",
            )
            .bind(self.chain)
            .bind(height(start)?)
            .bind(height(stop)?)
            .fetch_all(&mut *db)
            .await?;
            let mut known = BTreeMap::new();
            for (slot, hash, parent) in stored {
                let slot = slot.try_into().map_err(|_| "invalid stored slot")?;
                if slots.binary_search(&slot).is_err() {
                    self.undo(db, rpc, slot, clock).await?;
                } else {
                    known.insert(slot, (hash, parent));
                }
            }
            for slot in slots {
                clock.check()?;
                if let Some((hash, parent)) = known.remove(&slot) {
                    let (canonical, _) = rpc
                        .block(slot)
                        .map_err(|_| "block read failed")?
                        .ok_or("missing finalized block")?;
                    if self
                        .confirm(db, rpc, slot, canonical, (&hash, &parent), clock)
                        .await?
                    {
                        continue;
                    }
                }
                let b = Block::finalized(rpc, slot, &self.programs)?;
                if b.parent != self.root || b.previous != self.root_hash {
                    return Err("finalized parent mismatch".into());
                }
                self.write(db, rpc, b, true, clock).await?;
            }
            start = stop + 1;
        }
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM market.swaps WHERE chain_no=$1 AND block_number>$2",
        )
        .bind(self.chain)
        .bind(height(self.root)?)
        .fetch_one(db)
        .await?;
        self.rows = count.try_into().map_err(|_| "invalid row count")?;
        if self.tip <= self.root {
            self.tip = self.root;
            self.tip_hash = self.root_hash;
        }
        Ok(())
    }

    async fn follow(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut Rpc,
        endpoint: &Endpoint,
        clock: &Clock<'_>,
    ) -> Result<(), Error> {
        self.tip = self.root;
        self.tip_hash = self.root_hash;
        self.follower.watch(db, self.limits.cap).await?;
        let watched = self.follower.watched();
        let request = wire::subscription(&self.programs, &watched, self.root + 1);
        let mut feed = endpoint.connect(request, self.limits.pages.get().min(4));
        let mut deadline = Instant::now() + self.window.timeout;
        let mut refresh = Instant::now() + self.window.refresh;
        loop {
            clock.check()?;
            if Instant::now() >= deadline {
                return Err("Solana finality stalled".into());
            }
            let msg = timeout_at(deadline, feed.rx.recv())
                .await
                .map_err(|_| "Solana finality stalled")?
                .ok_or("subscription closed")?;
            match msg {
                Message::Block(raw) => {
                    if raw.slot <= self.root {
                        continue;
                    }
                    let b = wire::block(*raw, &self.programs).ok_or("invalid stream block")?;
                    if b.slot == self.tip && b.hash == self.tip_hash {
                        continue;
                    }
                    if b.parent != self.tip || b.previous != self.tip_hash {
                        return Err("confirmed parent mismatch".into());
                    }
                    if self.tip < b.slot {
                        let old:Option<Vec<u8>>=sqlx::query_scalar("SELECT block_hash::bytea FROM network.blocks WHERE chain_no=$1 AND block_number=$2")
                            .bind(self.chain).bind(height(b.slot)?).fetch_optional(&mut *db).await?;
                        if let Some(hash) = old {
                            if hash == b.hash {
                                self.tip = b.slot;
                                self.tip_hash = b.hash;
                                continue;
                            }
                            self.undo(db, rpc, b.slot, clock).await?;
                        }
                    }
                    self.write(db, rpc, b, false, clock).await?;
                }
                Message::Dead(slot) if slot > self.root => {
                    self.undo(db, rpc, slot, clock).await?;
                    return Err("dead slot".into());
                }
                Message::Final(slot) if slot > self.root => {
                    self.reconcile(db, rpc, slot, clock).await?;
                    deadline = Instant::now() + self.window.timeout;
                }
                _ => (),
            }
            if Instant::now() >= refresh {
                self.follower.watch(db, self.limits.cap).await?;
                if self.follower.watched() != watched {
                    return Ok(());
                }
                refresh = Instant::now() + self.window.refresh;
            }
        }
    }
}
pub(crate) async fn run(
    db: &mut PgConnection,
    rpc: &mut Rpc,
    chain: i16,
    limits: Settings,
    window: Window,
    clock: Clock<'_>,
) -> Result<(), Error> {
    let endpoint = Endpoint::load()?;
    let mut writer = Writer::load(db, chain, limits, window).await?;
    let mut startup = true;
    let mut outage = writer.window.poll.max(Duration::from_secs(1));
    loop {
        clock.check()?;
        // An unreachable provider is waited out. Counting it as a crash would halt the chain for good.
        let Ok(root) = block::root(rpc) else {
            eprintln!("Solana finalized head unavailable, retrying in {outage:?}");
            tokio::time::sleep(outage).await;
            outage = (outage * 2).min(Duration::from_secs(30));
            continue;
        };
        outage = writer.window.poll.max(Duration::from_secs(1));
        if startup {
            let mut tx = db.begin().await?;
            writer
                .refresh(&mut tx, rpc, writer.root + 1, root.max(writer.tip), &clock)
                .await?;
            clock.check()?;
            tx.commit().await?;
            startup = false;
        }
        writer.reconcile(db, rpc, root, &clock).await?;
        if let Some(endpoint) = &endpoint {
            match writer.follow(db, rpc, endpoint, &clock).await {
                Ok(()) => continue,
                Err(Error::Invalid(reason)) => eprintln!(
                    "Solana stream interrupted ({reason}), recovering from finalized blocks"
                ),
                Err(e) => return Err(e),
            }
            // The stream bypassed the polling cache. Read every watched
            // account once when returning to polling.
            writer.follower = Follower::new(chain);
        }
        // Finalized blocks already cover swaps across all programs. Keep
        // the account cache between ticks and skip per-pool signature scans.
        writer.follower.watch(db, writer.limits.cap).await?;
        let (_, report) = writer
            .follower
            .poll_accounts(db, rpc, &writer.limits, clock.now, clock.owned)
            .await?;
        if report.read_failure.is_some()
            || report.depth_failure.is_some()
            || !report.refused.is_empty()
        {
            eprintln!(
                "Solana account fallback incomplete: {} refused",
                report.refused.len()
            );
        }
        tokio::time::sleep(writer.window.poll).await;
    }
}
