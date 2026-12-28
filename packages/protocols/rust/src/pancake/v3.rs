pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/pancake/abi/v3-factory.json"));
pub static POOL: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/pancake/abi/v3-pool.json"));
