pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/aerodrome/abi/v2-factory.json"));
pub static POOL: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/aerodrome/abi/v2-pool.json"));
