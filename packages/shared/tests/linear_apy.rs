// spec: docs/product-specs/yield-apy-semantics.md#v1stats-apy
use bigdecimal::BigDecimal;
use shared::time_weighted_return::{linear_apy, MIN_APY_SPAN_SECS};

const SHARES: i64 = 17;
const ONE_CARVE_OUT_APY: f64 = -2.683_824;
const TWO_CARVE_OUTS_APY: f64 = -5.367_647;

struct Plusd {
    vault: i64,
    pocket: i64,
}

impl Plusd {
    fn staked() -> Self {
        Self {
            vault: SHARES,
            pocket: 0,
        }
    }

    fn carve_out(mut self, amount: i64) -> Self {
        self.vault -= amount;
        self.pocket += amount;
        self
    }

    fn write_down_burn(mut self, amount: i64) -> Self {
        self.pocket -= amount;
        self
    }

    fn assert_apy_after_8_days(&self, expected: f64) {
        let price = BigDecimal::from(self.vault) / BigDecimal::from(SHARES);
        let apy = linear_apy(&price, &BigDecimal::from(1), 8 * 86_400, MIN_APY_SPAN_SECS).unwrap();
        assert!((apy - expected).abs() < 1e-6, "{apy} != {expected}");
    }
}

#[test]
fn carve_out_gives_a_negative_apy() {
    let plusd = Plusd::staked().carve_out(1);
    assert_eq!((plusd.vault, plusd.pocket), (16, 1));
    plusd.assert_apy_after_8_days(ONE_CARVE_OUT_APY);
}

#[test]
fn write_down_burn_does_not_count_the_loss_twice() {
    let plusd = Plusd::staked().carve_out(1).write_down_burn(1);
    assert_eq!((plusd.vault, plusd.pocket), (16, 0));
    plusd.assert_apy_after_8_days(ONE_CARVE_OUT_APY);
}

#[test]
fn released_unclaimed_pocket_is_not_counted_as_recovered() {
    let plusd = Plusd::staked().carve_out(1).write_down_burn(1).carve_out(1);
    assert_eq!((plusd.vault, plusd.pocket), (15, 1));
    plusd.assert_apy_after_8_days(TWO_CARVE_OUTS_APY);
}
