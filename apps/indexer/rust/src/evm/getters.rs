//! Ask unknown contracts for the fields of a pool with one creation-code
//! `eth_call`. Every getter runs on a fixed gas allowance and only one word of
//! its answer is copied, so a contract decides nothing but its own fields. A
//! failure of the request is therefore the node's.
use super::*;

const NAMES: [&str; 6] = [
    "factory()",
    "token0()",
    "token1()",
    "fee()",
    "tickSpacing()",
    "stable()",
];
pub(super) const COUNT: usize = NAMES.len();
pub(super) type Fields = [Option<Hash>; COUNT];

/// The table of 24-byte entries, address then selector, follows this code. An
/// entry gives two words: whether exactly one word came back, then that word.
#[rustfmt::skip]
const PROGRAM: [u8; 76] = [
    0x61, 0x00, 76,             // PUSH2 table          [entry]
    0x60, 0x40,                 // PUSH1 output         [out entry]
    0x5b,                       // 5: next entry
    0x81, 0x38, 0x14,           // entry == CODESIZE
    0x60, 66, 0x57,             // jump to the end
    0x62, 0x01, 0xad, 0xb0,     // PUSH3 110000
    0x5a, 0x10,                 // GAS < 110000
    0x60, 74, 0x57,             // jump to the failure
    0x60, 24, 0x82, 0x60, 0, 0x39, // CODECOPY(0, entry, 24)
    0x60, 32,                   // one word at most
    0x81, 0x60, 32, 0x01,       // into out + 32
    0x60, 4, 0x60, 20,          // the selector
    0x60, 0, 0x51, 0x60, 96, 0x1c, // the address
    0x62, 0x01, 0x86, 0xa0,     // PUSH3 100000 gas
    0xfa,                       // STATICCALL
    0x3d, 0x60, 32, 0x14, 0x16, // success and RETURNDATASIZE == 32
    0x81, 0x52,                 // MSTORE(out, flag)
    0x60, 64, 0x01,             // out + 64
    0x90, 0x60, 24, 0x01, 0x90, // entry + 24
    0x60, 5, 0x56,              // loop
    0x5b,                       // 66: end
    0x60, 0x40, 0x90, 0x03, 0x60, 0x40, 0xf3, // RETURN(output, out - output)
    0x5b, 0xfe,                 // 74: the node allowed too little gas
];
/// What the program needs for one getter: its allowance, the loop around it and
/// 64 bytes of returned code. Below it the program fails instead of answering.
const GAS: u64 = 125_000;
/// Keeps a request at 15,200,000 gas, 3,000 bytes sent and 7,680 answered. Every
/// node must allow a call that much, and a created contract up to 24,576 bytes.
const POOLS: usize = 20;

pub(super) fn per_request(limits: Limits) -> NonZeroUsize {
    NonZeroUsize::new((limits.members.get() / COUNT).min(POOLS)).unwrap_or(NonZeroUsize::MIN)
}
fn request(pools: &[Address], block: &Value) -> Value {
    let mut data = PROGRAM.to_vec();
    for pool in pools {
        for name in NAMES {
            data.extend_from_slice(pool.as_slice());
            data.extend_from_slice(&keccak256(name)[..4]);
        }
    }
    let gas = 200_000 + GAS * (pools.len() * COUNT) as u64;
    json!([{"gas":format!("{gas:#x}"),"data":hex::encode_prefixed(data)},block])
}
fn parse(value: &Value, pools: usize) -> Result<Vec<Fields>> {
    let data = hex::decode(raw(value)?).map_err(|_| Invalid)?;
    if data.len() != pools * COUNT * 64 {
        return Err(Invalid);
    }
    data.chunks_exact(COUNT * 64)
        .map(|pool| {
            let mut fields = Fields::default();
            for (field, entry) in fields.iter_mut().zip(pool.chunks_exact(64)) {
                let (flag, word) = entry.split_at(32);
                *field = match (&flag[..31] == [0; 31].as_slice(), flag[31]) {
                    (true, 0) => None,
                    (true, 1) => Some(word.try_into().map_err(|_| Invalid)?),
                    _ => return Err(Invalid),
                };
            }
            Ok(fields)
        })
        .collect()
}
impl<E: Endpoint> Source<E> {
    /// One request. `None` is the contract's own failure to give one word.
    pub(super) fn fields(&mut self, pools: &[Address], block: &Value) -> Result<Vec<Fields>> {
        super::request(
            &mut self.endpoints,
            "eth_call",
            request(pools, block),
            |v| parse(v, pools.len()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpStream,
    };

    struct Node(String);
    impl Endpoint for Node {
        fn call(&mut self, method: &str, params: &Value) -> Result<Value> {
            let body = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string();
            let mut stream = TcpStream::connect(&self.0).unwrap();
            write!(
                stream,
                "POST / HTTP/1.0\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            let mut answer = String::new();
            stream.read_to_string(&mut answer).unwrap();
            let mut answer: Value =
                serde_json::from_str(answer.split_once("\r\n\r\n").unwrap().1).unwrap();
            match answer.get("error") {
                Some(_) => Err(Unavailable),
                None => Ok(answer["result"].take()),
            }
        }
    }
    /// Spends gas down to `left` on the last getter, then returns `size` bytes.
    fn spender(size: u32, left: u32) -> String {
        format!("5f3560e01c6322be3de11460125760405ff35b62{left:06x}5a1160125762{size:06x}5ff3")
    }

    #[test]
    #[ignore = "run via tests/pools.mjs against an anvil node"]
    fn contract_answers_only_for_itself() {
        let mut node = Node(std::env::var("INDEXER_TEST_NODE").unwrap());
        let codes = [
            "60075f5260205ff3".to_owned(),
            String::new(),
            "5b5f56".into(),
            "fe".into(),
            "60405ff3".into(),
            "601f5ff3".into(),
            "62ffffff5ff3".into(),
            "620186a05ffd".into(),
            spender(20_000, 20_000),
            spender(60_000, 200_000),
            spender(100_000, 450_000),
            spender(0, 100),
        ];
        let pools = (0..POOLS)
            .map(|i| Address::with_last_byte(0x80 + i as u8))
            .collect::<Vec<_>>();
        let put = |node: &mut Node, pool: &Address, code: &str| {
            node.call("anvil_setCode", &json!([pool, format!("0x{code}")]))
                .unwrap();
        };
        let mut seven = [0; 32];
        seven[31] = 7;
        let latest = json!("latest");
        let read = |node: &mut Node| {
            let params = request(&pools, &latest);
            parse(&node.call("eth_call", &params).unwrap(), POOLS).unwrap()
        };
        for (pool, code) in pools.iter().zip(codes.iter().cycle()) {
            put(&mut node, pool, code);
        }
        for (i, fields) in read(&mut node).into_iter().enumerate() {
            let expected = (i % codes.len() == 0).then_some(seven);
            assert_eq!(fields, [expected; COUNT], "contract {i}");
        }
        // Every getter spends all it is given, and one more still answers.
        for (i, pool) in pools.iter().enumerate() {
            put(&mut node, pool, &codes[if i == POOLS - 1 { 0 } else { 2 }]);
        }
        let fields = read(&mut node);
        assert_eq!(fields[POOLS - 1], [Some(seven); COUNT]);
        assert!(fields[..POOLS - 1].iter().all(|f| *f == [None; COUNT]));
        // A node that allows less gas fails the request, and blames no contract.
        for gas in [300_000, 1_000_000, 8_000_000] {
            let mut params = request(&pools, &latest);
            params[0]["gas"] = json!(format!("{gas:#x}"));
            assert_eq!(node.call("eth_call", &params), Err(Unavailable), "{gas}");
        }
    }
}
