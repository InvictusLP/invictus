//! Constant product and the two Solidly Newton solvers. O(1), at most 255 iterations.
use crate::{Int, Ratio, Result, ten};
const PPB: u32 = 1_000_000_000;
const E: u64 = 1_000_000_000_000_000_000;

fn validate(a: &Int, x: &Int, y: &Int, fee: u32, scale: u32, output: bool) -> Result<()> {
    if a <= &Int::ZERO {
        return Err(if output {
            "The amount out must be positive"
        } else {
            "The amount in must be positive"
        });
    }
    if x <= &Int::ZERO {
        return Err("The reserve in must be positive");
    }
    if y <= &Int::ZERO {
        return Err("The reserve out must be positive");
    }
    if fee >= scale {
        return Err("The fee must be at least 0 and below 1");
    }
    Ok(())
}

pub fn amount_out(a: Int, x: Int, y: Int, fee_ppb: u32) -> Result<Int> {
    validate(&a, &x, &y, fee_ppb, PPB, false)?;
    let kept = a * (PPB - fee_ppb);
    Ok(&kept * y / (x * PPB + kept))
}
pub fn amount_in(out: Int, x: Int, y: Int, fee_ppb: u32) -> Result<Int> {
    validate(&out, &x, &y, fee_ppb, PPB, true)?;
    if out >= y {
        return Err("The pool cannot pay out its whole reserve");
    }
    Ok(x * &out * PPB / ((y - out) * (PPB - fee_ppb)) + 1)
}
pub fn reserve_price(x: Int, y: Int, a: u8, b: u8) -> Result<Ratio> {
    Ratio::scaled(y, x, a, b)
}
pub fn reserve_liquidity(x: Int, y: Int) -> Result<Int> {
    if x <= Int::ZERO || y <= Int::ZERO {
        return Err("Reserves must be positive");
    }
    Ok((x * y).sqrt())
}

pub struct Pool {
    pub stable: bool,
    pub reserve_in: Int,
    pub reserve_out: Int,
    pub decimals_in: u8,
    pub decimals_out: u8,
    pub token_in_is_token0: bool,
}
fn invariant(x: &Int, y: &Int) -> Int {
    (x * y / E) * (x * x / E + y * y / E) / E
}
fn cube(x: &Int) -> Int {
    x * x / E * x / E
}
impl Pool {
    pub fn solidly_amount_out(&self, a: Int, fee_bps: u32) -> Result<Int> {
        self.quote(a, fee_bps, false)
    }
    pub fn ramses_amount_out(&self, a: Int, fee_ppm: u32) -> Result<Int> {
        self.quote(a, fee_ppm, true)
    }
    fn quote(&self, a: Int, fee: u32, ramses: bool) -> Result<Int> {
        let scale = if ramses { 1_000_000 } else { 10_000 };
        validate(&a, &self.reserve_in, &self.reserve_out, fee, scale, false)?;
        let net = &a - &a * fee / scale;
        let out = if !self.stable {
            &net * &self.reserve_out / (&self.reserve_in + net)
        } else {
            if self.decimals_in > 36 || self.decimals_out > 36 {
                return Err("Invalid token decimals");
            }
            let (si, so) = (ten(self.decimals_in), ten(self.decimals_out));
            let (s0, s1) = if self.token_in_is_token0 {
                (&si, &so)
            } else {
                (&so, &si)
            };
            let (x, y) = (&self.reserve_in * E / &si, &self.reserve_out * E / &so);
            let k = invariant(&x, &y);
            let paid = &y - solve(x + net * E / &si, k, &y, s0, s1, ramses)?;
            if paid < Int::ZERO {
                return Err("The stable curve paid a negative amount");
            }
            paid * so / E
        };
        if !ramses {
            return Ok(out);
        }
        if out <= Int::ZERO {
            return Err("The pair would pay nothing");
        }
        Ok(out - 1)
    }
}
fn solve(x: Int, target: Int, start: &Int, s0: &Int, s1: &Int, ramses: bool) -> Result<Int> {
    let mut y = start.clone();
    for _ in 0..255 {
        let k = if ramses {
            &x * cube(&y) / E + cube(&x) * &y / E
        } else {
            invariant(&x, &y)
        };
        let d = &x * 3u8 * (&y * &y / E) / E + cube(&x);
        if d == Int::ZERO {
            return Err("Division by zero");
        }
        let mut step = (&target - &k) * E / d;
        if ramses {
            y += &step;
            if step.magnitude().bits() <= 1 {
                return Ok(y);
            }
        } else {
            if step == Int::ZERO {
                if k < target {
                    // Aerodrome scales already-normalized amounts again in token order.
                    if invariant(&(&x * E / s0), &((&y + 1u8) * E / s1)) > target {
                        return Ok(y + 1);
                    }
                    step = 1.into();
                } else {
                    if k == target || invariant(&x, &(&y - 1)) < target {
                        return Ok(y);
                    }
                    step = (-1).into();
                }
            }
            y += step;
        }
    }
    if ramses {
        Ok(y)
    } else {
        Err("Stable curve did not converge")
    }
}
