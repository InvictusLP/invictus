//! Direct-socket peer admission only. Not a trusted reverse-proxy configuration.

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

/// Explicit exact peers, one bounded rate window each. The caller must pass a transport-supplied
/// socket address, never a value parsed from a user or forwarding header.
pub struct DirectPeerGate {
    windows: Mutex<BTreeMap<IpAddr, Option<Window>>>,
    per_minute: u16,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PeerRefusal {
    Forbidden,
    RateLimited,
    Unavailable,
}

impl DirectPeerGate {
    pub fn new(peers: &[IpAddr], per_minute: u16) -> Option<Self> {
        if peers.len() > 200 || !(1..=10_000).contains(&per_minute) {
            return None;
        }
        let windows = peers.iter().map(|ip| (ip.to_canonical(), None)).collect();
        Some(Self {
            windows: Mutex::new(windows),
            per_minute,
        })
    }

    pub fn admit(&self, connected_peer: SocketAddr) -> Result<(), PeerRefusal> {
        self.admit_at(connected_peer.ip(), Instant::now())
    }

    fn admit_at(&self, ip: IpAddr, at: Instant) -> Result<(), PeerRefusal> {
        let mut windows = self.windows.lock().map_err(|_| PeerRefusal::Unavailable)?;
        let state = windows
            .get_mut(&ip.to_canonical())
            .ok_or(PeerRefusal::Forbidden)?;
        if let Some(window) = state {
            if at.saturating_duration_since(window.start) < WINDOW {
                if window.count == self.per_minute {
                    return Err(PeerRefusal::RateLimited);
                }
                window.count += 1;
                return Ok(());
            }
        }
        *state = Some(Window {
            start: at,
            count: 1,
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_peers_and_independent_bounded_windows() {
        let a = "127.0.0.1".parse().unwrap();
        let a_mapped = "::ffff:127.0.0.1".parse().unwrap();
        let b = "::1".parse().unwrap();
        let rejected = "127.0.0.2".parse().unwrap();
        let at = Instant::now();
        let empty = DirectPeerGate::new(&[], 2).unwrap();
        assert_eq!(empty.admit_at(a, at), Err(PeerRefusal::Forbidden));
        let gate = DirectPeerGate::new(&[a, b], 2).unwrap();
        assert_eq!(gate.admit_at(rejected, at), Err(PeerRefusal::Forbidden));
        assert_eq!(gate.admit_at(a, at), Ok(()));
        assert_eq!(gate.admit_at(a_mapped, at), Ok(()));
        assert_eq!(
            gate.admit_at(a, at + WINDOW - Duration::from_nanos(1)),
            Err(PeerRefusal::RateLimited)
        );
        assert_eq!(gate.admit_at(b, at), Ok(()));
        assert_eq!(gate.admit_at(a, at + WINDOW), Ok(()));
        assert!(DirectPeerGate::new(&[a; 201], 2).is_none());
        assert!(DirectPeerGate::new(&[a], 0).is_none());
    }
}
