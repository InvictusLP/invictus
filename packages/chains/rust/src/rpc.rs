//! Loopback-only transport. The witness is trusted for canonical headers. Configure
//! independently operated local gateways for witness and data outside simulation.
use crate::packet::{Anchor, Packet, number};
use alloy_consensus::Header;
use alloy_primitives::{Address, B256};
use serde_json::{Value, json};
use std::process::Command;

pub struct Source {
    chain: u64,
    witness: u16,
    reader: u16,
    address: Address,
    topic: B256,
}

fn call(port: u16, method: &str, params: Value) -> Result<Value, String> {
    // No environment proxy, curlrc, redirects, DNS, or user-supplied URL.
    let request = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
    let output = Command::new("curl")
        .args([
            "-q",
            "--silent",
            "--noproxy",
            "*",
            "--max-time",
            "5",
            "--max-filesize",
            "16777216",
            "--json",
            &request.to_string(),
            "--write-out",
            "\n%{response_code} %{content_type}",
            &format!("http://127.0.0.1:{port}/"),
        ])
        .output()
        .map_err(|_| "cannot start local transport")?;
    if !output.status.success() {
        return Err(format!("{method} transport failed"));
    }
    let mut parts = output.stdout.rsplitn(2, |b| *b == b'\n');
    if parts.next().and_then(|s| s.split(|b| *b == b';').next())
        != Some(b"200 application/json".as_slice())
    {
        return Err("unexpected RPC response".into());
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Response {
        jsonrpc: String,
        id: u8,
        result: Value,
    }
    let response: Response = serde_json::from_slice(parts.next().ok_or("no RPC body")?)
        .map_err(|_| format!("{method} invalid response"))?;
    if response.jsonrpc != "2.0" || response.id != 1 || response.result.is_null() {
        return Err(format!("{method} missing result"));
    }
    Ok(response.result)
}

impl Source {
    pub fn new(
        chain: u64,
        witness: u16,
        reader: u16,
        address: Address,
        topic: B256,
    ) -> Result<Self, String> {
        if !matches!(chain, 8453 | 1 | 31337) || witness == reader || witness == 0 || reader == 0 {
            return Err("unsupported chain or invalid loopback ports".into());
        }
        Ok(Self {
            chain,
            witness,
            reader,
            address,
            topic,
        })
    }

    pub fn scope(&self) -> String {
        format!("eip155:{}:{}:{}", self.chain, self.address, self.topic)
    }

    pub fn head(&self) -> Result<u64, String> {
        for port in [self.reader, self.witness] {
            if number(&call(port, "eth_chainId", json!([]))?)? != self.chain {
                return Err("chain mismatch".into());
            }
        }
        number(&call(self.witness, "eth_blockNumber", json!([]))?)
    }

    pub fn anchor(&self, height: u64) -> Result<Anchor, String> {
        let value = call(
            self.witness,
            "eth_getBlockByNumber",
            json!([format!("0x{height:x}"), false]),
        )?;
        let hash: B256 =
            serde_json::from_value(value["hash"].clone()).map_err(|_| "invalid witness hash")?;
        let header: Header = serde_json::from_value(value).map_err(|_| "invalid witness header")?;
        if header.number != height || header.hash_slow() != hash {
            return Err("witness header mismatch".into());
        }
        Ok(Anchor {
            number: height,
            hash,
            parent_hash: header.parent_hash,
        })
    }

    pub fn prove(&self, parent: Anchor) -> Result<(Anchor, Value), String> {
        let height = parent.number.checked_add(1).ok_or("height overflow")?;
        let anchor = self.anchor(height)?;
        if anchor.parent_hash != parent.hash {
            return Err("parent changed".into());
        }
        let block = call(
            self.reader,
            "eth_getBlockByHash",
            json!([anchor.hash, true]),
        )?;
        let receipts = call(self.reader, "eth_getBlockReceipts", json!([anchor.hash]))?;
        let mut logs = call(
            self.reader,
            "eth_getLogs",
            json!([{"blockHash":anchor.hash,"address":self.address,"topics":[self.topic]}]),
        )?;
        for log in logs.as_array_mut().ok_or("invalid logs")? {
            let row = log.as_object_mut().ok_or("invalid log")?;
            row.remove("blockTimestamp");
            row.remove("blockTimestampMs");
        }
        let packet:Packet=serde_json::from_value(json!({
            "version":1,"from":height,"to":height,"parentHash":parent.hash,
            "address":self.address,"topic0":self.topic,"blocks":[{"anchor":anchor,"block":block,"receipts":receipts}],
            "candidates":logs
        })).map_err(|_|"invalid proof data")?;
        let rows = packet.stage(self.chain)?;
        if self.anchor(height)? != anchor {
            return Err("witness changed during proof".into());
        }
        Ok((anchor, rows))
    }
}
