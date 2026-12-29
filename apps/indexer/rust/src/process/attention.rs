use super::*;
use redis::{Client, Connection, RedisResult};

pub(super) struct Watch {
    key: String,
    policy: budget::Policy,
    bucket: budget::Shared,
    client: Option<Client>,
    connection: Option<Connection>,
}
impl Watch {
    pub fn new(
        client: Option<Client>,
        key: String,
        policy: budget::Policy,
        bucket: budget::Shared,
    ) -> Self {
        let mut w = Self {
            key,
            policy,
            bucket,
            client,
            connection: None,
        };
        w.connect();
        w
    }
    fn connect(&mut self) {
        let Some(client) = self.client.as_ref() else {
            return;
        };
        let timeout = Duration::from_millis(self.policy.request_ms);
        let open = || -> RedisResult<Connection> {
            let con = client.get_connection_with_timeout(timeout)?;
            con.set_read_timeout(Some(timeout))?;
            con.set_write_timeout(Some(timeout))?;
            Ok(con)
        };
        self.connection = open().ok();
        if self.connection.is_none() {
            eprintln!("attention unavailable, using background cadence");
        }
    }
    pub fn connected(&self) -> bool {
        self.connection.is_some()
    }
    pub fn wait_ms(&mut self, empty: bool, now: u64, elapsed: u64) -> u64 {
        if !self.connected() {
            self.connect();
        }
        let watched = self.connection.as_mut().and_then(|con| {
            redis::cmd("ZCOUNT")
                .arg(&self.key)
                .arg(format!("({now}"))
                .arg("+inf")
                .query::<u64>(con)
                .ok()
        });
        if watched.is_none() {
            self.connection = None;
        }
        let base = self
            .policy
            .period(watched.is_some_and(|n| n > 0), empty)
            .saturating_sub(elapsed);
        let wait = self.bucket.lock().map_or(base, |mut b| b.tick(base));
        if watched == Some(0) {
            wait.min(self.policy.watched_ms)
        } else {
            wait
        }
    }
    pub fn pipeline(
        &mut self,
        calls: &[Command],
        width: usize,
    ) -> Result<Vec<Option<String>>, &'static str> {
        let mut out = Vec::with_capacity(calls.len());
        for group in calls.chunks(width) {
            let mut pipe = redis::pipe();
            for command in group {
                let (name, args) = command.split_first().ok_or("empty cache command")?;
                pipe.cmd(name).arg(args);
            }
            let con = self.connection.as_mut().ok_or("Redis disconnected")?;
            match pipe.query::<Vec<Option<String>>>(con) {
                Ok(values) => out.extend(values),
                Err(_) => {
                    self.connection = None;
                    eprintln!("Redis disconnected, reconciliation pending");
                    return Err("Redis disconnected");
                }
            }
        }
        Ok(out)
    }
}

#[test]
fn no_cache_uses_slow_period_and_does_not_stop_the_reader() {
    let p = budget::Policy::default();
    let mut watch = Watch::new(
        None,
        "local:att:hot:eip155:1".into(),
        p,
        budget::Bucket::new("eip155:1".into(), p),
    );
    assert_eq!(watch.wait_ms(false, 50, 100), p.normal_ms - 100);
    assert_eq!(watch.wait_ms(true, 50, 0), p.idle_ms);
    assert_eq!(watch.wait_ms(false, 50, p.normal_ms), 0);
}
