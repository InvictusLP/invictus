use crate::Result;
use std::{
    env,
    io::{Read, Write},
    net::{IpAddr, TcpListener},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

pub struct Health(Arc<AtomicBool>);
impl Health {
    pub fn success(&self) {
        self.0.store(true, Ordering::Release);
    }
}

pub fn serve(stop: Arc<AtomicBool>) -> Result<Health> {
    let host: IpAddr = env::var("HEALTH_HOST")
        .unwrap_or_else(|_| "127.0.0.1".into())
        .parse()?;
    let port: u16 = env::var("HEALTH_PORT")
        .unwrap_or_else(|_| "8081".into())
        .parse()?;
    let ms: u64 = env::var("HEALTH_TIMEOUT_MS")
        .unwrap_or_else(|_| "1000".into())
        .parse()?;
    if !host.is_loopback() || port == 0 || !(1..=5000).contains(&ms) {
        return Err("invalid private probe settings".into());
    }
    let listener = TcpListener::bind((host, port))?;
    let ready = Arc::new(AtomicBool::new(false));
    let health = Health(ready.clone());
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else {
                stop.store(true, Ordering::Release);
                break;
            };
            let timeout = Some(Duration::from_millis(ms));
            if socket.set_read_timeout(timeout).is_err()
                || socket.set_write_timeout(timeout).is_err()
            {
                continue;
            }
            let mut buf = [0; 1024];
            let Ok(n) = socket.read(&mut buf) else {
                continue;
            };
            let status = if buf[..n].starts_with(b"GET /livez HTTP/1.") {
                "200 OK"
            } else if buf[..n].starts_with(b"GET /readyz HTTP/1.") {
                if ready.load(Ordering::Acquire) && !stop.load(Ordering::Acquire) {
                    "200 OK"
                } else {
                    "503 Unavailable"
                }
            } else {
                "404 Not Found"
            };
            let _ = write!(
                socket,
                "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
        }
    });
    Ok(health)
}
