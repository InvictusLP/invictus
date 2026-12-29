//! One pool token in, a swap and a mint at the resulting price. Only the math is shared across requests.
use super::super::{State as Api, http::etag, range};
use super::*;
use serde::Serialize;

struct Request {
    query: Query,
    bounds: Option<(String, String)>,
    balance: bool,
}

fn request(raw: Option<&str>) -> Result<(Request, Value), Problem> {
    let mut i = Input::query(raw)?;
    let mut amount = |name| {
        if i.has(name) {
            i.units(name)
        } else {
            Some(Int::ZERO)
        }
    };
    let base = amount("amountBase");
    let quote = amount("amountQuote");
    let fund = i.choice("fund", &["tokens", "native", "stable"], Some("tokens"));
    let balance = i.choice("balance", &["on", "off"], Some("on")) == Some("on");
    let custom = i.required_choice("range", &["full", "custom"]) == Some("custom");
    let mut bound = |name| (custom || i.has(name)).then(|| i.decimal(name)).flatten();
    let bounds = bound("low").zip(bound("high")).filter(|_| custom);
    let strategy = i.choice(
        "strategy",
        &["spot", "curve", "bid-ask", "custom"],
        Some("spot"),
    );
    let slippage = i.slippage("slippage");
    i.choice("speed", &["standard", "fast", "turbo"], Some("standard"));
    let input = i.finish()?;
    let (base, quote) = base.zip(quote).ok_or_else(|| Problem::invalid(vec![]))?;
    if (base == Int::ZERO) == (quote == Int::ZERO)
        || fund != Some("tokens")
        || strategy != Some("spot")
    {
        return Err(Problem::unanswerable(
            "Supply one pool token without a bin strategy",
        ));
    }
    let query = Query {
        sells_base: base > Int::ZERO,
        own_tokens: true,
        amount: base + quote,
        slippage,
    };
    Ok((
        Request {
            query,
            bounds,
            balance,
        },
        input,
    ))
}

#[derive(Serialize, Deserialize)]
pub(super) struct Deposit {
    spent: String,
    out: String,
    kept: String,
    paired: String,
    shape: String,
    impact: String,
    rate: String,
    at: u64,
}

impl Deposit {
    pub(super) fn wire(
        &self,
        q: &Query,
        slip: &Ratio,
        amount: impl Fn(&Int, bool) -> Result<Value, ReadError>,
        route: impl Fn(&Int, &str) -> Value,
    ) -> Result<Value, ReadError> {
        let (spent, out) = (ratio::units(&self.spent)?, ratio::units(&self.out)?);
        let (kept, paired) = (ratio::units(&self.kept)?, ratio::units(&self.paired)?);
        let (base, quote) = if q.sells_base {
            (&kept, &paired)
        } else {
            (&paired, &kept)
        };
        let whole = &slip.denominator * 100u32;
        let least = |a: &Int| (a * (&whole - &slip.numerator) / &whole).to_string();
        let swap = if spent == Int::ZERO {
            Value::Null
        } else {
            json!({
                "from":amount(&spent,true)?,"to":[amount(&out,false)?],
                "priceImpactPercent":Measured::Exact{value:&self.impact,observed_at:self.at},
                "routes":1,"route":route(&out,&self.rate),"savedUsd":unavailable::<String>("only the pool was asked")?
            })
        };
        let missing =
            unavailable::<String>("No execution plan or platform fee schedule is available")?;
        Ok(json!({
            "pays":[amount(&q.amount,true)?],"wrap":false,"bins":null,"swap":swap,
            "deposit":{"base":amount(base,q.sells_base)?,"quote":amount(quote,!q.sells_base)?,"shape":self.shape},
            "minimum":{"base":least(base),"quote":least(quote)},
            "fees":{"transactions":missing,"networkUsd":missing,"platformFeePercent":missing,"takenBy":missing,
              "platformFeeUsd":missing,"platformDiscountUsd":missing,"platformOpenUsd":missing,"discountEndsAt":null},
            "warnings":if &spent+&kept<q.amount || paired<out {vec!["Unspent base units stay in your wallet."]}else{vec![]}
        }))
    }
}

// In input/output order. The first side can fund more liquidity until the split crosses the target.
struct Fit {
    more: bool,
    kept: Int,
    paired: Int,
    out: Int,
    impact: Ratio,
}

fn simulate(row: &Row, r: &Request) -> Result<Deposit, ReadError> {
    quotable(row)?;
    let fee = row
        .fee_ppb
        .filter(|&v| v < PPB)
        .ok_or_else(|| no_data(NO_FEES))?;
    let q = &r.query;
    let down = q.sells_base == row.base_is_token0;
    if !row.caip2.starts_with("eip155:") {
        return Err(no_data("Only EVM deposits are supported"));
    }
    let mut shape = "Full range".to_owned();
    type FitAt<'a> = Box<dyn Fn(&Int) -> Result<Fit, ReadError> + 'a>;
    let fit: FitAt<'_> = match (
        row.protocol.as_str(),
        row.variant.as_str(),
        row.family.as_str(),
    ) {
        ("uniswap", "v2", "reserve") if row.curve.as_deref() != Some("stable") => {
            if r.bounds.is_some() {
                return Err(no_quote("A reserve pool takes the full range"));
            }
            let [a, b] = reserves(row, NO_STATE)?;
            let (x, y) = if down { (a, b) } else { (b, a) };
            if x == Int::ZERO || y == Int::ZERO {
                return Err(no_data("The pool has no reserves"));
            }
            if (&x + &q.amount).bits() > 112 || y.bits() > 112 {
                return Err(too_large());
            }
            Box::new(move |s| {
                let out = if s == &Int::ZERO {
                    Int::ZERO
                } else {
                    amount_out(s.clone(), x.clone(), y.clone(), fee).map_err(|_| too_large())?
                };
                let (a, b) = (&x + s, &y - &out);
                let left = &q.amount - s;
                let wanted = &left * &b / &a;
                let more = &left * &b > &out * &a;
                let (kept, paired) = if wanted > out {
                    (&out * &a / &b, out.clone())
                } else {
                    (left, wanted)
                };
                let before = &y * (&x * PPB + s * (PPB - fee));
                let impact = ratio::percent(&before - &b * &x * PPB, before)?;
                Ok(Fit {
                    more,
                    kept,
                    paired,
                    out,
                    impact,
                })
            })
        }
        ("uniswap" | "pancake" | "ramses", "v3", "tick") | ("aerodrome", "slipstream", "tick") => {
            if row.depth_block.is_none() || row.depth_block != row.state_block {
                return Err(no_data("Tick depth and state are from different blocks"));
            }
            if q.amount.bits() > 255 {
                return Err(too_large());
            }
            let ticks = row.depth.ticks()?;
            let missing = || no_data(NO_STATE);
            let root = ratio::units(row.sqrt_price.as_deref().ok_or_else(missing)?)?;
            let tick = row.tick.ok_or_else(missing)?;
            let liquidity = row
                .liquidity
                .as_deref()
                .and_then(|s| s.parse::<u128>().ok())
                .ok_or_else(missing)?;
            let spacing = row
                .tick_spacing
                .filter(|s| (1..=MAX_TICK).contains(s))
                .ok_or_else(missing)?;
            let end = |n| tick_to_sqrt_price(n).map_err(|_| missing());
            if !(MIN_TICK..MAX_TICK).contains(&tick)
                || root < end(tick)?
                || root > end(tick + 1)?
                || liquidity == 0
            {
                return Err(missing());
            }
            let bound = MAX_TICK / spacing * spacing;
            let (lo, hi) = if let Some((low, high)) = &r.bounds {
                let (a, b) = row
                    .base_decimals
                    .zip(row.quote_decimals)
                    .ok_or_else(missing)?;
                let (a, b) = if row.base_is_token0 { (a, b) } else { (b, a) };
                range::bounds(spacing, a, b, row.base_is_token0, low, high)?
            } else {
                (-bound, bound)
            };
            if lo < -bound || hi > bound {
                return Err(no_quote("Range exceeds usable ticks"));
            }
            shape = format!("Ticks {lo} to {hi}");
            let (lower, upper) = (end(lo)?, end(hi)?);
            let limit: Int = if down {
                end(MIN_TICK)? + 1
            } else {
                end(MAX_TICK)? - 1
            };
            Box::new(move |s| {
                let (p, out) = if s == &Int::ZERO {
                    (root.clone(), Int::ZERO)
                } else {
                    let state = tick::State {
                        sqrt_price: root.clone(),
                        tick,
                        liquidity,
                    };
                    let swap = quote_swap(
                        state,
                        &ticks,
                        fee / PPB_PER_PIP,
                        down,
                        s.clone(),
                        limit.clone(),
                    )
                    .map_err(|_| missing())?;
                    if swap.amount_in != *s {
                        return Err(too_large());
                    }
                    (swap.state.sqrt_price, swap.amount_out)
                };
                let impact = impact(&root * &root, &p * &p, down)?;
                let p = p.clamp(lower.clone(), upper.clone());
                let left = &q.amount - s;
                let (a, b) = if down { (&left, &out) } else { (&out, &left) };
                // V3 periphery rounds the intermediate product down before dividing for token0.
                let q96 = Int::from(1) << 96usize;
                let l0 = (p < upper).then(|| a * (&p * &upper / &q96) / (&upper - &p));
                let l1 = (p > lower).then(|| b * &q96 / (&p - &lower));
                let (more, l) = match (l0, l1) {
                    (Some(x), Some(y)) => (if down { x > y } else { y > x }, x.min(y)),
                    (Some(x), None) => (!down, x),
                    (None, Some(y)) => (down, y),
                    _ => return Err(missing()),
                };
                let l = u128::try_from(l).map_err(|_| too_large())?;
                let a = tick::amount0_delta(&p, &upper, l, true).map_err(|_| missing())?;
                let b = tick::amount1_delta(&lower, &p, l, true).map_err(|_| missing())?;
                let (kept, paired) = if down { (a, b) } else { (b, a) };
                Ok(Fit {
                    more,
                    kept,
                    paired,
                    out,
                    impact,
                })
            })
        }
        _ => {
            return Err(no_data(
                "This pool does not support a v2 or v3 deposit quote",
            ));
        }
    };
    // At most 256 probes. Each swap costs O(log n + crossed ticks) after one O(n) depth read.
    let (mut lo, mut hi) = (Int::ZERO, q.amount.clone());
    if !r.balance {
        hi = Int::ZERO
    }
    while lo < hi {
        let mid = (&lo + &hi) >> 1usize;
        if fit(&mid)?.more {
            lo = mid + 1
        } else {
            hi = mid
        }
    }
    let mut best = fit(&lo)?;
    if lo > Int::ZERO {
        let prev = fit(&(&lo - 1))?;
        if prev.paired >= best.paired && prev.kept >= best.kept {
            lo -= 1;
            best = prev
        }
    }
    if (best.paired == Int::ZERO && best.kept == Int::ZERO)
        || (lo > Int::ZERO && best.out == Int::ZERO)
        || (row.family == "reserve" && (best.kept == Int::ZERO || best.paired == Int::ZERO))
    {
        return Err(no_quote("These amounts cannot fund the position"));
    }
    Ok(Deposit {
        spent: lo.to_string(),
        out: best.out.to_string(),
        kept: best.kept.to_string(),
        paired: best.paired.to_string(),
        shape,
        impact: ratio::write(&best.impact, 4)?,
        rate: ratio::write(&at_rate(fee), 4)?,
        at: nonnegative_integer(row.state_at.ok_or_else(|| no_data(NO_STATE))?)?,
    })
}

fn fresh_block(row: &Row, now: i64, stale_after: u64) -> Result<u64, ReadError> {
    let block = row.state_block.ok_or_else(|| no_data(NO_STATE))?;
    let at = row.state_at.ok_or_else(|| no_data(NO_STATE))?;
    if at > now || now.abs_diff(at) >= stale_after {
        return Err(no_data("The pool state is stale or dated in the future"));
    }
    Ok(block)
}

async fn read(
    state: Api,
    path: path::PoolPath,
    r: Request,
    input: Value,
) -> Result<Value, ReadError> {
    let pool = path.find(&state.store).await?;
    let [rows] = state
        .store
        .read([Statement::new(READ, vec![Param::Integer(pool.pool_id)])])
        .await?;
    let row = parse::<Row>(&rows)?
        .pop()
        .ok_or_else(|| no_data(NO_STATE))?;
    let settings = state.settings.now();
    let now = unix_seconds()?;
    let block = fresh_block(&row, now, settings.market.stale_after_seconds)?;
    let version = format!(
        "{}:{block}:{:?}:{:?}:{:?}",
        pool.pool_id, row.revision, row.depth_block, row.depth_revision
    );
    let key = etag("quoteZap", &input, &version);
    let bytes = state
        .cache
        .body(&key, async {
            serde_json::to_vec(&simulate(&row, &r)?)
                .map(Into::into)
                .map_err(|_| ReadError::InvalidOutput)
        })
        .await?;
    let plan = serde_json::from_slice(&bytes).map_err(|_| ReadError::InvalidOutput)?;
    answer(&row, &r.query, &settings, now, Some(&plan))
}

pub(in crate::public_v1) async fn handle(
    State(state): State<Api>,
    path: path::Parts,
    RawQuery(raw): RawQuery,
) -> Response {
    let (path, r, input) = match path::parsed(path, request(raw.as_deref())) {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };
    match tokio::time::timeout(REQUEST_LIMIT, read(state, path, r, input)).await {
        Ok(Ok(v)) => (
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            axum::Json(v),
        )
            .into_response(),
        Ok(Err(e)) => Problem::from(e).into_response(),
        Err(_) => Problem::from(ReadError::Unavailable).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::public_v1::settings::Settings;

    fn row() -> Row {
        serde_json::from_value(json!({
        "family":"reserve","protocol":"uniswap","variant":"v2","caip2":"eip155:8453","fee_ppb":3000000,
        "base_is_token0":true,"base_trust":"trusted","quote_trust":"trusted","category":"high",
        "base_symbol":"A","quote_symbol":"B","base_name":"A","quote_name":"B","base_decimals":6,"quote_decimals":6,
        "reserve0":"1000000","reserve1":"1000000","state_block":7,"state_at":10,"extra":{},"points":[]
    })).unwrap()
    }

    #[test]
    fn reserves_balance_after_swap_in_either_direction() {
        let pool = row();
        for field in ["amountBase", "amountQuote"] {
            for n in 10..100 {
                let (r, _) = request(Some(&format!("range=full&{field}={n}&slippage=1"))).unwrap();
                let d = simulate(&pool, &r).unwrap();
                let spent = d.spent.parse::<i64>().unwrap();
                let output = |i: i64| i * 997 * 1_000_000 / (1_000_000_000 + i * 997);
                let first = (0..=n)
                    .find(|&s| (n - s) * (1_000_000 - output(s)) <= output(s) * (1_000_000 + s))
                    .unwrap();
                assert!(spent == first || spent == first - 1);
                assert_eq!(d.out, output(spent).to_string());
                let wire =
                    answer(&pool, &r.query, &Settings::default().now(), 10, Some(&d)).unwrap();
                assert_eq!(wire["fees"]["takenBy"]["status"], "unavailable");
                for side in ["base", "quote"] {
                    let v = wire["deposit"][side]["units"]
                        .as_str()
                        .unwrap()
                        .parse::<i64>()
                        .unwrap();
                    assert_eq!(wire["minimum"][side], (v * 99 / 100).to_string());
                }
            }
        }
    }

    #[test]
    fn range_and_freshness_are_checked_before_a_deposit() {
        let mut pool = row();
        assert!(request(Some("range=custom&amountQuote=100")).is_err());
        assert!(fresh_block(&pool, 20, 10).is_err());
        assert!(fresh_block(&pool, 9, 10).is_err());
        assert_eq!(fresh_block(&pool, 10, 10), Ok(7));
        pool.family = "tick".into();
        pool.variant = "v3".into();
        pool.tick_spacing = Some(60);
        pool.tick = Some(0);
        pool.sqrt_price = Some((Int::from(1) << 96usize).to_string());
        pool.liquidity = Some("1000000".into());
        pool.depth = serde_json::from_value(json!({"depth_state":"exact","grid":"ticks","points":[
          {"tick":-600,"net":"1000000"},{"tick":600,"net":"-1000000"}
        ]}))
        .unwrap();
        let (r, _) = request(Some("range=custom&low=0.99&high=1.01&amountQuote=1000")).unwrap();
        assert!(simulate(&pool, &r).is_err());
        pool.depth_block = Some(7);
        let d = simulate(&pool, &r).unwrap();
        assert_eq!(d.shape, "Ticks -120 to 120");
        assert_ne!(d.paired, "0");
        assert_ne!(d.kept, "0");
        let (r, _) = request(Some("range=custom&low=2&high=3&amountBase=1000")).unwrap();
        assert_eq!(simulate(&pool, &r).unwrap().spent, "0");
    }
}
