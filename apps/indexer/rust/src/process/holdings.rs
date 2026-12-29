//! Reads the followed wallets' positions on its own thread, so a slow answer never delays the chain's tail.
use super::*;
use crate::{
    evm::{Source, plan},
    positions,
    store::{Error, Lease},
};
use alloy_primitives::Address;
use std::{collections::BTreeMap, num::NonZeroUsize};

/// The wallets never read, then those read longest ago.
fn due(
    read: &mut BTreeMap<Address, u64>,
    tracked: &BTreeSet<Address>,
    now: u64,
    refresh: u64,
    most: usize,
) -> Vec<Address> {
    read.retain(|wallet, _| tracked.contains(wallet));
    let mut wallets = tracked
        .iter()
        .map(|w| (read.get(w).copied(), *w))
        .filter(|(at, _)| at.is_none_or(|at| now.saturating_sub(at) >= refresh))
        .collect::<Vec<_>>();
    wallets.sort_unstable();
    wallets.truncate(most);
    wallets.into_iter().map(|(_, w)| w).collect()
}

impl worker::Worker {
    pub async fn holdings(self) -> Result<(), Error> {
        let scope = format!("{}:positions", self.route.chain.slug.to_ascii_lowercase());
        let managers = positions::managers(&mut *self.work.acquire().await?, self.chain).await?;
        if managers.is_empty() {
            return Ok(());
        };
        let lease = Lease {
            scope: &scope,
            holder: &self.holder,
        };
        let mut read = BTreeMap::new();
        let mut failures = 0;
        while !self.stop.load(Ordering::Acquire) {
            let s = self.settings.borrow().clone();
            let poll = s.positions.poll_ms.get();
            match self.pass(&s, &lease, &managers, &mut read).await {
                Ok(()) => failures = 0,
                Err(e) => {
                    failures = (failures + 1).min(5);
                    let reason = match e {
                        Error::Invalid(reason) => reason,
                        _ => "database failed",
                    };
                    eprintln!("{scope} deferred, {reason}");
                }
            }
            tokio::select! {
                ()=stopping(&self.stop)=>(),
                ()=sleep(Duration::from_millis(poll << failures))=>(),
            }
        }
        lease.release(&mut *self.work.acquire().await?).await
    }
    async fn pass(
        &self,
        s: &settings::Settings,
        lease: &Lease<'_>,
        managers: &[positions::Manager],
        read: &mut BTreeMap<Address, u64>,
    ) -> Result<(), Error> {
        // Two processes reading the same wallets would only cost twice: the block number orders their writes.
        let ttl = u32::try_from(s.positions.poll_ms.get().saturating_mul(3))
            .ok()
            .and_then(|ms| ms.try_into().ok())
            .ok_or("invalid lease TTL")?;
        let mut db = self.work.acquire().await?;
        if !lease.renew(&mut db, ttl).await? && !lease.acquire(&mut db, ttl).await? {
            return Ok(());
        }
        let tracked = positions::tracked(&mut db).await?;
        drop(db);
        let now = (self.clock.now)();
        let wallets = due(
            read,
            &tracked,
            now,
            s.positions.refresh_ms.get(),
            s.positions.wallets.get(),
        );
        if wallets.is_empty() {
            return Ok(());
        }
        let bucket = self.bucket.as_ref().ok_or("missing chain budget")?;
        let rpc = self.rpc(&self.route.live, false, 1, 1).metered(
            self.executor.clone(),
            s.cadence(&self.route.chain.id),
            bucket.clone(),
            self.stop.clone(),
        );
        let topics = plan(&self.route.chain.id)
            .map_err(|_| "unknown deployment")?
            .live;
        let mut source =
            Source::new(vec![rpc], topics, 1, NonZeroUsize::MIN).map_err(|_| "invalid source")?;
        let result = positions::read(
            &self.work,
            &mut source,
            self.chain,
            managers,
            &wallets,
            s.multicall(),
            s.positions.max_per_wallet,
        )
        .await;
        // A failed deployment or incomplete Transfer range must not starve the next wallets.
        read.extend(wallets.into_iter().map(|w| (w, now)));
        let report = result?;
        if report.beyond > 0 || report.refused > 0 {
            eprintln!(
                "{} left {} positions beyond the wallet bound and {} of refused pools",
                lease.scope, report.beyond, report.refused
            );
        }
        Ok(())
    }
}

#[test]
fn unread_wallets_come_first_and_removed_ones_are_forgotten() {
    let [a, b, c, gone] = [1, 2, 3, 4].map(Address::repeat_byte);
    let tracked = BTreeSet::from([a, b, c]);
    let mut read = BTreeMap::from([(a, 100), (b, 50), (gone, 0)]);
    assert_eq!(due(&mut read, &tracked, 150, 100, 9), [c, b]);
    assert_eq!(due(&mut read, &tracked, 200, 100, 2), [c, b]);
    assert!(!read.contains_key(&gone));
    read.insert(c, 200);
    assert!(due(&mut read, &tracked, 149, 100, 9).is_empty());
}
