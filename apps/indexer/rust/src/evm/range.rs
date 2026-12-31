//! The cursor and tip anchor a range. Adjacent observed blocks must link.
//! The independent receipt audit covers omissions between sampled headers.
use super::*;

pub(crate) const MAX_LOGS: usize = 50_000;

impl<E: Endpoint> Source<E> {
    /// Use timestamped range logs on a metered endpoint. Replay can supply
    /// complete linked headers instead.
    pub fn sparse(mut self) -> Self {
        self.sparse = true;
        self
    }

    pub(super) fn ancestor(&mut self, mut child: Full, height: u64) -> Result<Full> {
        while child.header.block.height > height {
            let parent = child.header.parent;
            let n = child.header.block.height - 1;
            child = request(
                &mut self.endpoints,
                "eth_getBlockByHash",
                json!([hex::encode_prefixed(parent), false]),
                |v| {
                    let b = header(v, Some(n))?;
                    if b.header.block.hash != parent {
                        return Err(Invalid);
                    }
                    Ok(b)
                },
            )?;
            self.remember(child);
        }
        Ok(child)
    }
    #[cfg(feature = "live-store")]
    pub(crate) fn fork_at(&mut self, height: u64) -> Result<Block> {
        if !self.sparse {
            return self.at(height);
        }
        let child = *self.ring.range(height..).next().ok_or(Invalid)?.1;
        Ok(self.ancestor(child, height)?.header.block)
    }

    fn page(
        &mut self,
        r: Range,
        items: &mut Vec<Value>,
        samples: &mut BTreeSet<u64>,
    ) -> Result<bool> {
        let filter = self
            .filter(json!({"fromBlock":format!("{:#x}",r.from),"toBlock":format!("{:#x}",r.to)}));
        let known = self.span.limit().is_some_and(|n| r.to - r.from >= n);
        let result = if known {
            Err(TooWide)
        } else {
            request(&mut self.endpoints, "eth_getLogs", filter, |v| {
                let page = v.as_array().ok_or(Invalid)?;
                if page.len() >= 10_000 {
                    return Err(TooLarge);
                }
                for item in page {
                    if !(r.from..=r.to).contains(&quantity(&item["blockNumber"])?) {
                        return Err(Invalid);
                    }
                }
                Ok(page.clone())
            })
        };
        let mid = r.from.midpoint(r.to);
        match result {
            Ok(page) => {
                // A split may produce many valid pages. Bound the combined
                // batch too, so the runner can retry a shorter prefix.
                if items.len() + page.len() > MAX_LOGS {
                    return Err(TooLarge);
                }
                if page.is_empty() && r.from < r.to {
                    samples.insert(mid);
                }
                items.extend(page);
                Ok(false)
            }
            Err(e @ (TooLarge | TooWide)) if r.from < r.to => {
                samples.insert(mid);
                let left = self.page(
                    Range {
                        from: r.from,
                        to: mid,
                    },
                    items,
                    samples,
                )?;
                if e == TooWide {
                    self.span.accepted(mid - r.from + 1);
                }
                let right = self.page(
                    Range {
                        from: mid + 1,
                        to: r.to,
                    },
                    items,
                    samples,
                )?;
                // A range limit is remembered, so only a large answer shrinks the next range.
                Ok(e == TooLarge || left || right)
            }
            Err(e) => Err(e),
        }
    }

    // Each split boundary is a child tip. Empty pages also check their own midpoint.
    pub(super) fn range_logs(
        &mut self,
        r: Range,
        tip: Full,
        cursor: Option<Full>,
    ) -> Result<(Vec<Log>, bool)> {
        let mut items = vec![];
        let mut missing = BTreeSet::new();
        let split = self.page(r, &mut items, &mut missing)?;
        let mut anchors = BTreeMap::from([(r.to, tip)]);
        if let Some(c) = cursor {
            anchors.insert(c.header.block.height, c);
        }
        let mut seen = BTreeMap::new();
        for item in &items {
            let n = quantity(&item["blockNumber"])?;
            let hash = bytes::<32>(&item["blockHash"])?;
            if !(r.from..=r.to).contains(&n) || hash == [0; 32] {
                return Err(Invalid);
            }
            let time = if item["blockTimestamp"].is_null() {
                if !anchors.contains_key(&n) {
                    missing.insert(n);
                }
                None
            } else {
                Some(
                    quantity(&item["blockTimestamp"])?
                        .checked_mul(1000)
                        .ok_or(Invalid)?,
                )
            };
            if seen
                .insert(n, (hash, time))
                .is_some_and(|old| old != (hash, time))
            {
                return Err(Invalid);
            }
        }
        let heights = missing.into_iter().collect::<Vec<_>>();
        let params = heights
            .iter()
            .map(|n| json!([format!("{n:#x}"), false]))
            .collect::<Vec<_>>();
        for h in self.many("eth_getBlockByNumber", &params, |i, v| {
            header(v, Some(heights[i]))
        })? {
            anchors.insert(h.header.block.height, h);
        }
        let mut tail = vec![];
        for (&n, b) in &anchors {
            let h = b.header;
            if let Some((hash, time)) = seen.get(&n) {
                if *hash != h.block.hash || time.is_some_and(|t| t != h.time_ms) || !self.hit(b) {
                    return Err(Invalid);
                }
            } else if n >= r.from && self.hit(b) {
                tail.push(b)
            }
            if let Some(prev) = n.checked_sub(1)
                && let Some(hash) = anchors
                    .get(&prev)
                    .map(|p| p.header.block.hash)
                    .or_else(|| seen.get(&prev).map(|p| p.0))
                && h.parent != hash
            {
                return Err(Invalid);
            }
        }
        let mut logs = Vec::with_capacity(items.len());
        for item in items {
            let height = quantity(&item["blockNumber"])?;
            let (hash, time) = *seen.get(&height).ok_or(Invalid)?;
            let ms = time
                .or_else(|| anchors.get(&height).map(|b| b.header.time_ms))
                .ok_or(Invalid)?;
            if ms > tip.header.time_ms || cursor.is_some_and(|c| ms < c.header.time_ms) {
                return Err(Invalid);
            }
            logs.push(decode(&item, &self.topics, Block { height, hash }, ms)?);
        }
        let topics = self.topics.clone();
        for group in tail.chunks(3) {
            let params = group
                .iter()
                .map(|b| {
                    self.filter(json!({"blockHash":hex::encode_prefixed(b.header.block.hash)}))
                })
                .collect::<Vec<_>>();
            for part in self.many("eth_getLogs", &params, |i, v| {
                parse_logs(v, &topics, std::slice::from_ref(group[i]))
            })? {
                if logs.len() + part.len() > MAX_LOGS {
                    return Err(TooLarge);
                }
                logs.extend(part);
            }
        }
        logs.sort_by_key(|l| (l.at.height, l.at.index));
        if logs
            .windows(2)
            .any(|w| w[0].at.height == w[1].at.height && w[0].at.index == w[1].at.index)
        {
            return Err(Invalid);
        }
        Ok((logs, split))
    }
}
