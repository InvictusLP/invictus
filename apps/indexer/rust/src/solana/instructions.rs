// Generated from the pinned program IDLs by tests/fixtures/instructions.mjs.
use invictus_protocols::Variant::{self, *};

pub(super) enum Call {
    Pool(usize, bool),
    Router,
}
pub(super) fn call(variant: Variant, bytes: &[u8]) -> Option<Call> {
    use Call::*;
    Some(match (variant, bytes.get(..8)?) {
        // initialize_customizable_permissionless_lb_pair
        (Dlmm, [46, 39, 41, 135, 111, 183, 200, 64]) => Pool(0, false),
        // initialize_customizable_permissionless_lb_pair2
        (Dlmm, [243, 73, 129, 126, 51, 19, 241, 107]) => Pool(0, false),
        // initialize_lb_pair
        (Dlmm, [45, 154, 237, 210, 221, 15, 166, 92]) => Pool(0, false),
        // initialize_lb_pair2
        (Dlmm, [73, 59, 36, 120, 237, 83, 108, 198]) => Pool(0, false),
        // initialize_permission_lb_pair
        (Dlmm, [108, 102, 213, 85, 251, 3, 53, 21]) => Pool(1, false),
        // swap
        (Dlmm, [248, 198, 158, 145, 225, 117, 135, 200]) => Pool(0, true),
        // swap2
        (Dlmm, [65, 75, 63, 76, 235, 91, 91, 136]) => Pool(0, true),
        // swap_exact_out
        (Dlmm, [250, 73, 101, 33, 38, 207, 75, 184]) => Pool(0, true),
        // swap_exact_out2
        (Dlmm, [43, 215, 247, 132, 137, 60, 243, 81]) => Pool(0, true),
        // swap_with_price_impact
        (Dlmm, [56, 173, 230, 208, 173, 228, 156, 205]) => Pool(0, true),
        // swap_with_price_impact2
        (Dlmm, [74, 98, 192, 214, 177, 51, 75, 51]) => Pool(0, true),
        // initialize_customizable_pool
        (Damm, [20, 161, 241, 24, 189, 221, 180, 2]) => Pool(5, false),
        // initialize_pool
        (Damm, [95, 180, 10, 172, 84, 174, 232, 40]) => Pool(6, false),
        // initialize_pool_with_dynamic_config
        (Damm, [149, 82, 72, 197, 253, 252, 68, 15]) => Pool(7, false),
        // swap
        (Damm, [248, 198, 158, 145, 225, 117, 135, 200]) => Pool(1, true),
        // swap2
        (Damm, [65, 75, 63, 76, 235, 91, 91, 136]) => Pool(1, true),
        // create_customizable_pool
        (Clmm, [43, 68, 212, 167, 89, 47, 164, 1]) => Pool(2, false),
        // create_pool
        (Clmm, [233, 146, 209, 142, 207, 104, 64, 188]) => Pool(2, false),
        // swap
        (Clmm, [248, 198, 158, 145, 225, 117, 135, 200]) => Pool(2, true),
        // swap_router_base_in
        (Clmm, [69, 125, 115, 218, 245, 186, 242, 196]) => Router,
        // swap_v2
        (Clmm, [43, 4, 237, 11, 26, 201, 30, 98]) => Pool(2, true),
        // initialize
        (Cpmm, [175, 175, 109, 31, 13, 152, 155, 237]) => Pool(3, false),
        // initialize_with_permission
        (Cpmm, [63, 55, 254, 65, 49, 178, 89, 121]) => Pool(4, false),
        // swap_base_input
        (Cpmm, [143, 190, 90, 218, 196, 30, 51, 222]) => Pool(3, true),
        // swap_base_output
        (Cpmm, [55, 217, 98, 86, 163, 74, 180, 173]) => Pool(3, true),
        // buy
        (PumpSwap, [102, 6, 61, 18, 1, 218, 235, 234]) => Pool(0, true),
        // buy_exact_quote_in
        (PumpSwap, [198, 46, 21, 82, 180, 217, 232, 112]) => Pool(0, true),
        // buy_exact_quote_in_v2
        (PumpSwap, [194, 171, 28, 70, 104, 77, 91, 47]) => Pool(0, true),
        // buy_v2
        (PumpSwap, [184, 23, 238, 97, 103, 197, 211, 61]) => Pool(0, true),
        // create_pool
        (PumpSwap, [233, 146, 209, 142, 207, 104, 64, 188]) => Pool(0, false),
        // sell
        (PumpSwap, [51, 230, 133, 164, 1, 127, 131, 173]) => Pool(0, true),
        // sell_v2
        (PumpSwap, [93, 246, 130, 60, 231, 233, 64, 178]) => Pool(0, true),
        _ => return None,
    })
}
