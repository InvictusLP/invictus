use super::*;
pub(super) const SYSTEM: &str = "11111111111111111111111111111111";
pub(super) const TOKEN: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub(super) const ATA: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
pub(super) const BUDGET: &str = "ComputeBudget111111111111111111111111111111";
pub(super) const CPMM: &str = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
pub(super) const CLMM: &str = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
pub(super) const DLMM: &str = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
pub(super) const DAMM: &str = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
const BAD_IX: &str = "undecodable";
const UNLISTED: &str = "unknown-instruction";
fn bytes<const N: usize>(data: &[u8], at: usize) -> Result<[u8; N]> {
    data.get(at..at + N)
        .ok_or(BAD_IX)?
        .try_into()
        .map_err(|_| BAD_IX)
}
// Account positions and discriminators follow the pinned layouts in src/solana/programs.ts.
pub(super) fn instruction(program: &str, a: &[&str], d: &[u8]) -> Result<(&'static str, V)> {
    let width = match program {
        SYSTEM => 4,
        TOKEN | ATA | BUDGET => 1,
        CPMM | CLMM | DLMM | DAMM => 8,
        _ => return Err(UNKNOWN),
    };
    let tag = hex::encode(d.get(..width).ok_or(UNLISTED)?);
    let size = |len, accounts| {
        if d.len() == len && accounts {
            Ok(())
        } else {
            Err(BAD_IX)
        }
    };
    let n = a.len();
    let u = |i| bytes(d, i).map(|b| u64::from_le_bytes(b).to_string());
    let wide = |i| bytes(d, i).map(|b| u128::from_le_bytes(b).to_string());
    // Widened: jzon negates a number as it stores it, which i32::MIN overflows.
    let int = |i| bytes(d, i).map(|b| i64::from(i32::from_le_bytes(b)));
    Ok(match (program, tag.as_str()) {
        (SYSTEM, "02000000") => {
            size(12, n == 2)?;
            ("transfer", object! {from:a[0],to:a[1],lamports:u(4)?})
        }
        (TOKEN, "0c") => {
            size(10, n == 4)?;
            (
                "transferChecked",
                object! {source:a[0],mint:a[1],destination:a[2],authority:a[3],amount:u(1)?,decimals:d[9]},
            )
        }
        (TOKEN, "11") => {
            size(1, n == 1)?;
            ("syncNative", object! {account:a[0]})
        }
        (ATA, "01") => {
            size(1, n == 6)?;
            (
                "createIdempotent",
                object! {payer:a[0],account:a[1],owner:a[2],mint:a[3]},
            )
        }
        (BUDGET, "02") => {
            size(5, true)?;
            (
                "setComputeUnitLimit",
                object! {units:u32::from_le_bytes(bytes(d,1)?)},
            )
        }
        (BUDGET, "03") => {
            size(9, true)?;
            ("setComputeUnitPrice", object! {microLamports:u(1)?})
        }
        (CPMM, "8fbe5adac41e33de") => {
            size(24, n == 13)?;
            (
                "swapBaseInput",
                object! {payer:a[0],pool:a[3],inputAccount:a[4],outputAccount:a[5],inputMint:a[10],outputMint:a[11],amountIn:u(8)?,minimumAmountOut:u(16)?},
            )
        }
        (DLMM, "414b3f4ceb5b5b88") => {
            size(28, n >= 17 && int(24)? == 0)?;
            (
                "swap2",
                object! {pool:a[0],userInAccount:a[4],userOutAccount:a[5],mintX:a[6],mintY:a[7],user:a[10],amountIn:u(8)?,minimumAmountOut:u(16)?},
            )
        }
        (DLMM, "03dd95da6f8d76d5") => {
            // The 64 strategy parameter bytes have no reading here, so only zeros pass.
            let plain = d.get(41..105).is_some_and(|p| p.iter().all(|&b| b == 0));
            size(109, n >= 15 && int(105)? == 0 && plain)?;
            (
                "addLiquidityByStrategy2",
                object! {position:a[0],pool:a[1],userTokenX:a[3],userTokenY:a[4],mintX:a[7],mintY:a[8],sender:a[9],amountX:u(8)?,amountY:u(16)?,activeId:int(24)?,maxActiveBinSlippage:int(28)?,minBinId:int(32)?,maxBinId:int(36)?,strategyType:d[40]},
            )
        }
        (DLMM, "cc02c391359191cd") => {
            let bps = u16::from_le_bytes(bytes(d, 16)?);
            size(22, n >= 16 && int(18)? == 0 && (1..=10000).contains(&bps))?;
            (
                "removeLiquidityByRange2",
                object! {position:a[0],pool:a[1],userTokenX:a[3],userTokenY:a[4],mintX:a[7],mintY:a[8],sender:a[9],fromBinId:int(8)?,toBinId:int(12)?,bpsToRemove:bps},
            )
        }
        (DLMM, "8f13f291d50f6873") => {
            size(16, n == 7 && int(12)? > 0)?;
            (
                "initializePosition2",
                object! {payer:a[0],position:a[1],pool:a[2],owner:a[3],lowerBinId:int(8)?,width:int(12)?},
            )
        }
        (DLMM, "ae5a2373ba2893e2" | "3b7cd4765b986e9d") => {
            size(8, n == 5)?;
            (
                if tag.starts_with("ae") {
                    "closePosition2"
                } else {
                    "closePositionIfEmpty"
                },
                object! {position:a[0],sender:a[1],rentReceiver:a[2]},
            )
        }
        (DAMM, "f8c69e91e17587c8") => {
            size(24, n == 14)?;
            (
                "swap",
                object! {pool:a[1],inputAccount:a[2],outputAccount:a[3],mintA:a[6],mintB:a[7],payer:a[8],referralAccount:(a[11]!=DAMM).then_some(a[11]),amountIn:u(8)?,minimumAmountOut:u(16)?},
            )
        }
        (DAMM, "b59d59438fb63448" | "5055d14818ceb16c") => {
            let off = usize::from(tag.starts_with("50"));
            size(40, n == 14 + off)?;
            let k = &a[off..];
            (
                if off == 0 {
                    "addLiquidity"
                } else {
                    "removeLiquidity"
                },
                object! {pool:k[0],position:k[1],tokenAAccount:k[2],tokenBAccount:k[3],tokenAMint:k[6],tokenBMint:k[7],owner:k[9],liquidityDelta:wide(8)?,tokenAAmountThreshold:u(24)?,tokenBAmountThreshold:u(32)?},
            )
        }
        (CLMM, "2b04ed0b1ac91e62") => {
            size(41, n >= 14)?;
            if d[40] > 1 {
                return Err(BAD_IX);
            }
            (
                "swapV2",
                object! {payer:a[0],pool:a[2],inputAccount:a[3],outputAccount:a[4],inputMint:a[11],outputMint:a[12],amount:u(8)?,otherAmountThreshold:u(16)?,sqrtPriceLimitX64:wide(24)?,isBaseInput:d[40]==1},
            )
        }
        (CLMM, "851d59df45eeb00a") => {
            if n < 15 || !matches!(d.get(40..), Some([0] | [1, 0..=1])) {
                return Err(BAD_IX);
            }
            (
                "increaseLiquidityV2",
                object! {owner:a[0],pool:a[2],personalPosition:a[4],tokenAccount0:a[7],tokenAccount1:a[8],mint0:a[13],mint1:a[14],liquidity:wide(8)?,amount0Max:u(24)?,amount1Max:u(32)?},
            )
        }
        (CLMM, "3a7fbc3e4f52c460") => {
            size(40, n >= 16)?;
            (
                "decreaseLiquidityV2",
                object! {owner:a[0],pool:a[3],personalPosition:a[2],recipientAccount0:a[9],recipientAccount1:a[10],mint0:a[14],mint1:a[15],liquidity:wide(8)?,amount0Min:u(24)?,amount1Min:u(32)?},
            )
        }
        _ => return Err(UNLISTED),
    })
}
