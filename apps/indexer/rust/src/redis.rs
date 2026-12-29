//! Pipeline over a connected, authenticated Redis stream. The writer only
//! expects integer script replies and short bulk strings from HGET. Discard
//! the connection on a partial reply, error or malformed frame.
use crate::publish::{Command, Port};
use std::io::{BufRead, BufReader, Read, Write};

type Result<T> = std::result::Result<T, &'static str>;
pub struct Redis<S> {
    stream: Option<BufReader<S>>,
}
impl<S: Read + Write> Redis<S> {
    pub fn ping(&mut self) -> Result<()> {
        let mut connection = self.stream.take().ok_or("Redis stream disconnected")?;
        let mut reply = [0; 7];
        connection
            .get_mut()
            .write_all(b"*1\r\n$4\r\nPING\r\n")
            .and_then(|_| connection.get_mut().flush())
            .and_then(|_| connection.read_exact(&mut reply))
            .map_err(|_| "Redis probe failed")?;
        if &reply != b"+PONG\r\n" {
            return Err("unexpected Redis probe response");
        }
        self.stream = Some(connection);
        Ok(())
    }
    /// The transport owner sets read and write deadlines before handoff.
    pub fn new(stream: S) -> Self {
        Self {
            stream: Some(BufReader::new(stream)),
        }
    }
}
fn read(stream: &mut impl BufRead) -> Result<Option<String>> {
    let mut line = Vec::new();
    stream
        .take(65)
        .read_until(b'\n', &mut line)
        .map_err(|_| "Redis read failed")?;
    let text = std::str::from_utf8(&line)
        .ok()
        .and_then(|s| s.strip_suffix("\r\n"))
        .ok_or("invalid Redis frame")?;
    if let Some(integer) = text.strip_prefix(':') {
        return integer
            .parse::<i64>()
            .map(|i| Some(i.to_string()))
            .map_err(|_| "invalid Redis integer");
    }
    if text == "$-1" {
        return Ok(None);
    }
    let n = text
        .strip_prefix('$')
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&n| n <= 64)
        .ok_or("unexpected Redis reply")?;
    let mut bytes = vec![0; n + 2];
    stream
        .read_exact(&mut bytes)
        .map_err(|_| "short Redis reply")?;
    if &bytes[n..] != b"\r\n" {
        return Err("invalid Redis bulk string");
    }
    bytes.truncate(n);
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "invalid Redis text")
}
impl<S: Read + Write> Port for Redis<S> {
    fn pipeline(&mut self, calls: &[Command]) -> Result<Vec<Option<String>>> {
        let mut wire = vec![];
        for call in calls {
            if call.is_empty() {
                return Err("empty Redis command");
            }
            write!(wire, "*{}\r\n", call.len()).map_err(|_| "Redis encoding failed")?;
            for arg in call {
                write!(wire, "${}\r\n{}\r\n", arg.len(), arg)
                    .map_err(|_| "Redis encoding failed")?;
            }
        }
        let mut connection = self.stream.take().ok_or("Redis stream disconnected")?;
        connection
            .get_mut()
            .write_all(&wire)
            .and_then(|_| connection.get_mut().flush())
            .map_err(|_| "Redis write failed")?;
        let mut answers = Vec::with_capacity(calls.len());
        for call in calls {
            let answer = read(&mut connection)?;
            if call[0] != "HGET" && answer.as_deref().is_none_or(|s| s.parse::<u64>().is_err()) {
                return Err("invalid Redis command result");
            }
            answers.push(answer);
        }
        self.stream = Some(connection);
        Ok(answers)
    }
}
#[test]
fn rejects_invalid_frames() {
    for bytes in [
        "$65\r\n",
        "$3\r\na",
        "$3\r\nabc-\n",
        "-ERR bad command\r\n",
        ":NaN\r\n",
    ] {
        assert!(read(&mut bytes.as_bytes()).is_err());
    }
    assert_eq!(
        read(&mut "$3\r\nabc\r\n".as_bytes()),
        Ok(Some("abc".into()))
    );
}
