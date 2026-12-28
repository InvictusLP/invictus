pub static PAIR: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/ramses/abi/v2-pair.json"));
pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v2-factory.json"));
