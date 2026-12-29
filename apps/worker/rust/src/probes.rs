//! Private, bounded, one-request HTTP probes with no request logging.
use crate::intake::Error;
use sqlx::PgPool;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::timeout,
};

pub(crate) struct Probes {
    listener: TcpListener,
    limit: Duration,
    pub started: Arc<AtomicBool>,
}

impl Probes {
    pub async fn bind() -> Result<Self, Error> {
        let get = |key: &str, default: &str| match std::env::var(key) {
            Ok(v) => Ok(v),
            Err(std::env::VarError::NotPresent) => Ok(default.to_owned()),
            _ => Err(Error::InvalidConfig),
        };
        let host = get("HEALTH_HOST", "0.0.0.0")?;
        let port = get("HEALTH_PORT", "8081")?
            .parse::<u16>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or(Error::InvalidConfig)?;
        let ms = get("HEALTH_TIMEOUT_MS", "2000")?
            .parse::<u64>()
            .ok()
            .filter(|n| (100..=30000).contains(n))
            .ok_or(Error::InvalidConfig)?;
        let listener = TcpListener::bind((host.as_str(), port))
            .await
            .map_err(|_| Error::NotReady)?;
        Ok(Self {
            listener,
            limit: Duration::from_millis(ms),
            started: Arc::default(),
        })
    }
    pub async fn serve(&self, pool: &PgPool) -> Result<(), Error> {
        let mut requests = JoinSet::new();
        loop {
            tokio::select! {
                result=self.listener.accept(),if requests.len()<16=>{
                    let (socket,_)=result.map_err(|_|Error::NotReady)?;
                    let pool=pool.clone();
                    let limit=self.limit;
                    let started=self.started.clone();
                    requests.spawn(async move{
                        let _=timeout(limit*3,answer(socket,&pool,&started,limit)).await;
                    });
                }
                result=requests.join_next(),if !requests.is_empty()=>{
                    if matches!(result,Some(Err(_))){return Err(Error::Storage);}
                }
            }
        }
    }
}

fn route(line: &str) -> u16 {
    let mut words = line.split_ascii_whitespace();
    if words.next() != Some("GET") {
        return 405;
    }
    let path = words.next().unwrap_or_default().split('?').next();
    if !matches!(words.next(), Some("HTTP/1.0" | "HTTP/1.1")) || words.next().is_some() {
        return 400;
    }
    match path {
        Some("/livez") => 200,
        Some("/readyz") => 503,
        _ => 404,
    }
}

async fn answer(
    mut stream: TcpStream,
    pool: &PgPool,
    started: &AtomicBool,
    limit: Duration,
) -> std::io::Result<()> {
    let mut buf = [0; 4096];
    let mut n = 0;
    while n < buf.len() && !buf[..n].windows(4).any(|s| s == b"\r\n\r\n") {
        let read = stream.read(&mut buf[n..]).await?;
        if read == 0 {
            return Ok(());
        }
        n += read;
    }
    let mut status = std::str::from_utf8(&buf[..n])
        .ok()
        .filter(|text| text.contains("\r\n\r\n"))
        .and_then(|text| text.lines().next())
        .map_or(400, route);
    if status == 503 && started.load(Ordering::Acquire) {
        let ready = sqlx::query_scalar::<_, bool>(
            "SELECT owner='rust' AND NOT pg_is_in_recovery()
           AND NOT has_column_privilege('worker','system.outbox','dispatched_at','UPDATE')
           FROM worker_job.control WHERE singleton",
        )
        .fetch_one(pool);
        if matches!(timeout(limit, ready).await, Ok(Ok(true))) && started.load(Ordering::Acquire) {
            status = 200;
        }
    }
    let (reason, message) = match status {
        200 => ("OK", "ok"),
        503 => ("Service Unavailable", "unavailable"),
        405 => ("Method Not Allowed", "method not allowed"),
        404 => ("Not Found", "not found"),
        _ => ("Bad Request", "bad request"),
    };
    let body = format!(r#"{{"status":"{message}"}}"#);
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(flavor = "current_thread")]
    async fn liveness_stays_up_while_readiness_drains() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy_with(sqlx::postgres::PgConnectOptions::new_without_pgpass());
        for (line, status) in [
            ("GET /livez?probe HTTP/1.1", 200),
            ("GET /readyz HTTP/1.1", 503),
            ("POST /livez HTTP/1.1", 405),
            ("GET /other HTTP/1.1", 404),
        ] {
            let mut socket = TcpStream::connect(listener.local_addr().unwrap())
                .await
                .unwrap();
            let (server, _) = listener.accept().await.unwrap();
            socket
                .write_all(format!("{line}\r\nHost: test\r\n\r\n").as_bytes())
                .await
                .unwrap();
            answer(
                server,
                &pool,
                &AtomicBool::new(false),
                Duration::from_secs(1),
            )
            .await
            .unwrap();
            let mut response = String::new();
            socket.read_to_string(&mut response).await.unwrap();
            assert!(response.starts_with(&format!("HTTP/1.1 {status} ")));
        }
    }
}
