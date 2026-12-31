#![cfg(feature = "liveness-launcher")]

use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    process::{Child, Command, Stdio},
    sync::mpsc,
    time::Duration,
};

const LAUNCHER: &str = env!("CARGO_BIN_EXE_invictus-telegram-liveness");
const LIMIT: Duration = Duration::from_secs(3);

fn launcher() -> Command {
    let mut command = Command::new(LAUNCHER);
    command.env_clear();
    // Winsock needs SystemRoot even for a loopback-only bind.
    #[cfg(windows)]
    command.env("SystemRoot", std::env::var_os("SystemRoot").unwrap());
    command
}

struct LocalProcess(Child);
impl Drop for LocalProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn http(address: SocketAddr, method: &str, path: &str) -> (u16, String) {
    let mut stream = TcpStream::connect_timeout(&address, LIMIT).unwrap();
    stream.set_read_timeout(Some(LIMIT)).unwrap();
    stream.set_write_timeout(Some(LIMIT)).unwrap();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap();
    (
        head.split_whitespace().nth(1).unwrap().parse().unwrap(),
        body.to_owned(),
    )
}

#[test]
fn refuses_production_shape_and_redacts_startup_errors() {
    for args in [
        vec![],
        vec!["--liveness-only", "127.0.0.1:0"],
        vec!["--liveness-only", "0", "extra"],
    ] {
        let result = launcher().args(args).output().unwrap();
        assert_eq!(result.status.code(), Some(2));
        assert_eq!(
            result.stderr,
            b"usage: invictus-telegram-liveness --liveness-only <port>\n"
        );
        assert!(result.stdout.is_empty());
    }

    let existing = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = existing.local_addr().unwrap().port();
    let result = launcher()
        .args(["--liveness-only", &port.to_string()])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty());
    assert_eq!(result.stderr, b"telegram liveness listener unavailable\n");
}

#[test]
fn runs_a_loopback_only_process_without_webhook_or_readiness() {
    let mut process = LocalProcess(
        launcher()
            .args(["--liveness-only", "0"])
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap(),
    );
    let stdout = process.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        if BufReader::new(stdout).read_line(&mut line).is_ok() {
            let _ = tx.send(line);
        }
    });
    let line = rx.recv_timeout(LIMIT).unwrap();
    let address: SocketAddr = line
        .trim_end()
        .strip_prefix("telegram liveness only: ")
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(address.ip(), IpAddr::V4(Ipv4Addr::LOCALHOST));
    assert_ne!(address.port(), 0);
    assert_eq!(http(address, "GET", "/livez"), (200, String::new()));
    assert_eq!(http(address, "HEAD", "/livez"), (200, String::new()));
    assert_eq!(http(address, "GET", "/readyz"), (404, String::new()));
    assert_eq!(
        http(address, "POST", "/telegram/webhook"),
        (404, String::new())
    );
    process.0.kill().unwrap();
    assert!(!process.0.wait().unwrap().success());
    assert!(TcpStream::connect_timeout(&address, LIMIT).is_err());
}
