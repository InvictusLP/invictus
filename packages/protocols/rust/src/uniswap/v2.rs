pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v2-factory.json"));
pub static PAIR: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v2-pair.json"));
pub const FEE_PPB: u32 = 3_000_000;
