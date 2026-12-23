// spec: docs/product-specs/yield-apy-semantics.md#v1stats-apy
use std::str::FromStr;

use bigdecimal::BigDecimal;
use shared::time_weighted_return::{linear_apy, MIN_APY_SPAN_SECS};

fn apy_over_8_days(latest: &str) -> f64 {
    let price = |p: &str| BigDecimal::from_str(p).unwrap();
    linear_apy(&price(latest), &price("1"), 8 * 86_400, MIN_APY_SPAN_SECS).unwrap()
}

#[test]
fn default_losses_count_once_at_carve_out() {
    let first_carve_out = "0.941176";
    let after_write_down_burn = first_carve_out;
    let second_carve_out = "0.882352";
    let released_unclaimed_pocket = second_carve_out;

    assert!(apy_over_8_days(first_carve_out) < 0.0);
    assert_eq!(
        apy_over_8_days(after_write_down_burn),
        apy_over_8_days(first_carve_out)
    );
    assert!(apy_over_8_days(second_carve_out) < apy_over_8_days(first_carve_out));
    assert!((apy_over_8_days(released_unclaimed_pocket) + 5.368).abs() < 0.001);
}
