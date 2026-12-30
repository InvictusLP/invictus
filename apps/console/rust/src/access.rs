//! Direct-socket address and rate checks only. Not a trusted reverse-proxy configuration.

use std::{
    collections::BTreeMap,
    net::{IpAddr, SocketAddr},
    sync::Mutex,
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(60);

struct Window {
    start: Instant,
    count: u16,
}

/// Explicit addresses or CIDR ranges, one bounded rate window each. The caller must pass a transport-supplied
/// socket address, never a value parsed from a user or forwarding header.
#[derive(Default)]
pub struct AddressGate {
    ranges: Vec<Network>,
    windows: Mutex<BTreeMap<IpAddr, Window>>,
    per_minute: u16,
}

#[derive(Debug, PartialEq, Eq)]
pub enum AddressRefusal {
    Forbidden,
    RateLimited,
    Unavailable,
}

#[derive(PartialEq, Eq)]
pub(crate) struct Network(IpAddr, u8);

impl Network {
    pub(crate) fn parse(s: &str) -> Option<Self> {
        let (base, prefix) = s.split_once('/').map_or((s, None), |(a, b)| (a, Some(b)));
        let ip = base.parse::<IpAddr>().ok()?;
        let max = if ip.is_ipv4() { 32 } else { 128 };
        let bits = match prefix {
            None => max,
            Some(n)
                if (n.len() == 1 || !n.starts_with('0'))
                    && n.bytes().all(|b| b.is_ascii_digit()) =>
            {
                n.parse().ok()?
            }
            _ => return None,
        };
        (bits <= max).then_some(Self(ip, bits))
    }

    fn contains(&self, ip: IpAddr) -> bool {
        match (self.0, ip) {
            (IpAddr::V4(a), IpAddr::V4(b)) => {
                (u32::from(a) ^ u32::from(b)).leading_zeros() >= u32::from(self.1)
            }
            (IpAddr::V6(a), ip) => {
                // Node's BlockList also matches IPv4 sockets to IPv4-mapped IPv6 subnets.
                let b = match ip {
                    IpAddr::V4(b) => b.to_ipv6_mapped(),
                    IpAddr::V6(b) => b,
                };
                (u128::from(a) ^ u128::from(b)).leading_zeros() >= u32::from(self.1)
            }
            _ => false,
        }
    }
}

impl AddressGate {
    pub(crate) fn configure(&mut self, ranges: Vec<Network>, per_minute: u16) {
        self.ranges = ranges;
        self.per_minute = per_minute;
    }

    pub fn new(addresses: &[IpAddr], per_minute: u16) -> Option<Self> {
        if addresses.len() > 200 || !(1..=10_000).contains(&per_minute) {
            return None;
        }
        let ranges = addresses
            .iter()
            .map(|ip| Network(*ip, if ip.is_ipv4() { 32 } else { 128 }))
            .collect();
        Some(Self {
            ranges,
            windows: Mutex::new(BTreeMap::new()),
            per_minute,
        })
    }

    pub fn check(&self, connected_address: SocketAddr) -> Result<(), AddressRefusal> {
        self.check_at(connected_address.ip(), Instant::now())
    }

    fn check_at(&self, ip: IpAddr, at: Instant) -> Result<(), AddressRefusal> {
        let ip = ip.to_canonical();
        if !self.ranges.iter().any(|r| r.contains(ip)) {
            return Err(AddressRefusal::Forbidden);
        }
        let mut windows = self
            .windows
            .lock()
            .map_err(|_| AddressRefusal::Unavailable)?;
        if let Some(window) = windows.get_mut(&ip)
            && at.saturating_duration_since(window.start) < WINDOW
        {
            if window.count >= self.per_minute {
                return Err(AddressRefusal::RateLimited);
            }
            window.count += 1;
            return Ok(());
        }
        if windows.len() >= 10_000 {
            windows.retain(|_, w| at.saturating_duration_since(w.start) < WINDOW);
            if windows.len() >= 10_000 {
                return Err(AddressRefusal::RateLimited);
            }
        }
        windows.insert(
            ip,
            Window {
                start: at,
                count: 1,
            },
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_ranges_match_the_socket_family_and_prefix() {
        let local = "127.0.0.1".parse().unwrap();
        for (range, allowed) in [
            ("127.0.0.0/8", true),
            ("127.0.0.2/31", false),
            ("::ffff:127.0.0.0/104", true),
            ("::1", false),
        ] {
            assert_eq!(Network::parse(range).unwrap().contains(local), allowed);
        }
        for bad in ["127.0.0.1/08", "127.0.0.1/33", "::/129", "::/", "not-an-ip"] {
            assert!(Network::parse(bad).is_none());
        }
    }

    #[test]
    fn exact_addresses_and_independent_bounded_windows() {
        let a = "127.0.0.1".parse().unwrap();
        let a_mapped = "::ffff:127.0.0.1".parse().unwrap();
        let b = "::1".parse().unwrap();
        let rejected = "127.0.0.2".parse().unwrap();
        let at = Instant::now();
        let empty = AddressGate::new(&[], 2).unwrap();
        assert_eq!(empty.check_at(a, at), Err(AddressRefusal::Forbidden));
        let gate = AddressGate::new(&[a, b], 2).unwrap();
        assert_eq!(gate.check_at(rejected, at), Err(AddressRefusal::Forbidden));
        assert_eq!(gate.check_at(a, at), Ok(()));
        assert_eq!(gate.check_at(a_mapped, at), Ok(()));
        assert_eq!(
            gate.check_at(a, at + WINDOW - Duration::from_nanos(1)),
            Err(AddressRefusal::RateLimited)
        );
        assert_eq!(gate.check_at(b, at), Ok(()));
        assert_eq!(gate.check_at(a, at + WINDOW), Ok(()));
        assert!(AddressGate::new(&[a; 201], 2).is_none());
        assert!(AddressGate::new(&[a], 0).is_none());
    }
}
