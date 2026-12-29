use super::*;
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Semaphore,
};

pub struct Health {
    pub budgets: Vec<budget::Shared>,
    pub started: Vec<Arc<AtomicBool>>,
    pub draining: Arc<AtomicBool>,
    pub work: PgPool,
    pub renewals: PgPool,
    pub cache: Cache,
    pub timeout: Duration,
}
impl Health {
    fn running(&self) -> bool {
        !self.draining.load(Ordering::Acquire)
            && !self.started.is_empty()
            && self.started.iter().all(|s| s.load(Ordering::Acquire))
    }
    async fn ready(&self) -> bool {
        if !self.running() {
            return false;
        }
        let stores = async {
            for pool in [&self.work, &self.renewals] {
                if sqlx::query("SELECT 1").execute(pool).await.is_err() {
                    return false;
                }
            }
            if let Some(cache) = self.cache.0.clone() {
                return tokio::task::spawn_blocking(move || {
                    cache.try_lock().is_ok_and(|mut c| c.ping().is_ok())
                })
                .await
                .unwrap_or(false);
            }
            true
        };
        timeout(self.timeout, stores).await.unwrap_or(false) && self.running()
    }
    async fn answer(&self, s: TcpStream) -> std::io::Result<()> {
        let mut input = [0; 4096];
        let mut len = 0;
        while len < input.len() && !input[..len].windows(4).any(|w| w == b"\r\n\r\n") {
            s.readable().await?;
            match s.try_read(&mut input[len..]) {
                Ok(0) => return Ok(()),
                Ok(n) => len += n,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
                Err(e) => return Err(e),
            }
        }
        let first = input[..len].split(|&b| b == b'\r').next();
        let status = if !input[..len].windows(4).any(|w| w == b"\r\n\r\n") {
            "400 Bad Request"
        } else {
            match first {
                Some(b"GET /livez HTTP/1.1" | b"GET /livez HTTP/1.0") => "200 OK",
                Some(b"GET /readyz HTTP/1.1" | b"GET /readyz HTTP/1.0") => {
                    if self.ready().await {
                        "200 OK"
                    } else {
                        "503 Service Unavailable"
                    }
                }
                _ => "404 Not Found",
            }
        };
        let metrics = matches!(
            first,
            Some(b"GET /metrics HTTP/1.1" | b"GET /metrics HTTP/1.0")
        );
        let body: String = if metrics {
            self.budgets
                .iter()
                .filter_map(|b| b.lock().ok().map(|b| b.metrics()))
                .collect()
        } else {
            String::new()
        };
        let status = if metrics { "200 OK" } else { status };
        let reply = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let mut rest = reply.as_bytes();
        while !rest.is_empty() {
            s.writable().await?;
            match s.try_write(rest) {
                Ok(0) => break,
                Ok(n) => rest = &rest[n..],
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }
    pub async fn serve(self, listener: TcpListener) {
        let permits = Arc::new(Semaphore::new(16));
        let health = Arc::new(self);
        while let Ok((socket, _)) = listener.accept().await {
            let Ok(permit) = permits.clone().try_acquire_owned() else {
                continue;
            };
            let health = health.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let _ = timeout(
                    health.timeout + Duration::from_millis(250),
                    health.answer(socket),
                )
                .await;
            });
        }
        eprintln!("health listener failed");
        health.draining.store(true, Ordering::Release);
    }
}

#[cfg(test)]
#[tokio::test(flavor = "current_thread")]
async fn a_single_unstarted_halted_or_draining_chain_prevents_readiness() {
    let pool = PgPool::connect_lazy_with(sqlx::postgres::PgConnectOptions::new_without_pgpass());
    let health = Health {
        started: (0..2).map(|_| Arc::new(AtomicBool::new(true))).collect(),
        draining: Arc::new(AtomicBool::new(false)),
        work: pool.clone(),
        renewals: pool,
        cache: Cache(None, 1, None),
        budgets: vec![],
        timeout: Duration::from_millis(100),
    };
    assert!(health.running());
    for chain in &health.started {
        chain.store(false, Ordering::Release);
        assert!(!health.ready().await);
        chain.store(true, Ordering::Release);
    }
    health.draining.store(true, Ordering::Release);
    assert!(!health.ready().await);
}
