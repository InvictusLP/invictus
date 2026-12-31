//! Pub/sub messages invalidate the view. Values come from committed rows,
//! so even a forged publication cannot supply a price or create a swap.
use super::*;
use crate::public_v1::{
    ReadError, address, candles,
    card::StoredPrice,
    detail,
    measurement::{Freshness, Measured, nonnegative_integer, unavailable},
    ratio,
    store::{Param, Statement, parse},
    unix_seconds,
};
use invictus_protocols::Int;

const POOL:&str="
SELECT p.family, p.curve, c.base_token_id=p.token0_id AS base_is_token0,
       bt.decimals AS base, qt.decimals AS quote, ps.block_number AS height,
       ps.sqrt_price::text AS sqrt_price, ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1,
       extract(epoch FROM ps.block_time)::bigint AS state_at,
       bp.price_usd::text AS quote_price, bp.state AS quote_price_state, bp.reason AS quote_price_reason,
       extract(epoch FROM bp.observed_at)::bigint AS quote_price_at
FROM market.pools p
JOIN market.pool_cards c ON c.pool_id=p.pool_id
JOIN asset.tokens bt ON bt.token_id=c.base_token_id
JOIN asset.tokens qt ON qt.token_id=c.quote_token_id
JOIN market.pool_state ps ON ps.pool_id=p.pool_id
LEFT JOIN asset.prices bp ON bp.token_id=c.quote_token_id
WHERE p.pool_id=$1::bigint AND p.status IN ('discovered','verified')";
const SWAPS:&str="
SELECT block_number AS height, event_index AS position, floor(extract(epoch FROM block_time))::bigint AS time,
       amount0::text, amount1::text, encode(tx_hash,'hex') AS tx
FROM market.swaps WHERE pool_id=$1::bigint
ORDER BY block_time DESC, block_number DESC, tx_index DESC, event_index DESC LIMIT 50";
#[derive(Deserialize)]
struct Pool {
    #[serde(flatten)]
    spot: detail::Spot,
    #[serde(flatten)]
    usd: StoredPrice,
    family: String,
    base: u8,
    quote: u8,
    height: i64,
}
#[derive(Deserialize)]
struct Trade {
    height: i64,
    position: i64,
    time: i64,
    amount0: String,
    amount1: String,
    tx: String,
}
impl Trade {
    fn wire(
        self,
        chain: &str,
        base0: bool,
        decimals: [u8; 2],
        places: usize,
    ) -> Result<Option<Value>, ReadError> {
        let (base, quote) = if base0 {
            (self.amount0, self.amount1)
        } else {
            (self.amount1, self.amount0)
        };
        let buy = base.starts_with('-');
        let magnitude = |v: &str| ratio::units(v.strip_prefix('-').unwrap_or(v));
        let b = magnitude(&base)?;
        let q = magnitude(&quote)?;
        if b == Int::ZERO || q == Int::ZERO || buy == quote.starts_with('-') {
            return Ok(None);
        }
        let price = ratio::multiply(
            &ratio::tokens(&q, decimals[1])?,
            &ratio::inverse(&ratio::tokens(&b, decimals[0])?)?,
        );
        Ok(Some(
            json!({"id":format!("{}-{}",nonnegative_integer(self.height)?,nonnegative_integer(self.position)?),
            "time":nonnegative_integer(self.time)?,"side":if buy{"buy"}else{"sell"},"price":ratio::trimmed(&price,places)?,
            "base":b.to_string(),"quote":q.to_string(),"trader":null,"txHash":address::transaction(chain,&self.tx)?,
            "valueUsd":unavailable::<String>("no USD value stored for this swap")?}),
        ))
    }
}
pub(super) async fn read(state: &State, feed: &Feed) -> Result<Value, ReadError> {
    let id = feed.id;
    let params = || vec![Param::Integer(id)];
    let statements = [
        Statement::policed(POOL, params()),
        Statement::new(SWAPS, params()),
    ];
    let ([pool, swaps], candle) =
        candles::current(state, id, feed.interval, feed.length, statements).await?;
    let p = parse::<Pool>(&pool)?.pop().ok_or(ReadError::Unavailable)?;
    let settings = state.settings.now();
    let places = settings.market.depth_places;
    let fresh = Freshness::new(unix_seconds()?, settings.market.stale_after_seconds)?;
    let price = detail::pool_price(&p.spot, &p.family, Some(p.base), Some(p.quote), fresh)?;
    let quote = p.usd.figure(fresh)?.map(|value| ratio::read(&value))?;
    let usd = match &price {
        Measured::Unavailable { reason } => unavailable(reason)?,
        Measured::Exact { value, observed_at } => {
            ratio::worth(value, *observed_at, &quote, settings.live.usd_places)?
        }
        Measured::Stale { value, observed_at } => {
            match ratio::worth(value, *observed_at, &quote, settings.live.usd_places)? {
                Measured::Exact { value, observed_at } => Measured::Stale { value, observed_at },
                other => other,
            }
        }
    };
    let price = price.map(|value| ratio::write(&value, places))?;
    let swaps = parse::<Trade>(&swaps)?
        .into_iter()
        .filter_map(|s| {
            s.wire(feed.slug, p.spot.base_is_token0, [p.base, p.quote], places)
                .transpose()
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(
        json!({"price":price,"priceUsd":usd,"candle":candle,"interval":feed.interval,
        "swaps":swaps,"liquidityRevision":nonnegative_integer(p.height)?}),
    )
}
#[test]
fn swap_side_and_price_use_the_base_token_decimals() {
    let trade = Trade {
        height: 9,
        position: 7,
        time: 123,
        amount0: "5000000".into(),
        amount1: "-2000000000000000000".into(),
        tx: "ab".repeat(32),
    };
    let v = trade.wire("base", false, [18, 6], 18).unwrap().unwrap();
    assert_eq!(v["side"], "buy");
    assert_eq!(v["price"], "2.5");
    assert_eq!(v["base"], "2000000000000000000");
}
