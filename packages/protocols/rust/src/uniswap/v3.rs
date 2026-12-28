pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v3-factory.json"));
pub static POOL: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v3-pool.json"));
pub static POSITION_MANAGER: crate::evm::Contract = crate::evm::Contract::new(include_str!(
    "../../../src/uniswap/abi/v3-position-manager.json"
));
