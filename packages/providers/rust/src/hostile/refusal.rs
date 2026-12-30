use super::*;

#[tokio::test]
async fn keeps_the_start_of_a_refusal_only_when_asked() {
    for (status, asked, kept) in [(400, 0, ""), (400, 6, "reason"), (403, 6, "")] {
        let (client, listener) = peer().await;
        tokio::spawn(async move {
            let (mut socket, _) = incoming(&listener).await;
            let answer = format!("HTTP/1.1 {status} No\r\nContent-Length: 11\r\n\r\nreason long");
            socket.write_all(answer.as_bytes()).await.unwrap();
        });
        let mut req = get("https://good.test/refused");
        assert_eq!(req.refusal_bytes, 0);
        req.refusal_bytes = asked;
        let answer = client.guarded_fetch(req).await.unwrap();
        assert_eq!(
            (answer.status, answer.body.as_slice()),
            (status, kept.as_bytes())
        );
    }
}

#[tokio::test]
async fn a_refusal_has_a_hard_ceiling_and_the_same_deadline() {
    let (client, listener) = peer().await;
    let server = tokio::spawn(async move {
        let (mut socket, _) = incoming(&listener).await;
        socket
            .write_all(b"HTTP/1.1 400 No\r\nContent-Length: 4097\r\n\r\n")
            .await
            .unwrap();
        socket.write_all(&[b'x'; 4097]).await.unwrap();
        let (mut stalled, _) = incoming(&listener).await;
        stalled
            .write_all(b"HTTP/1.1 400 No\r\nContent-Length: 2\r\n\r\nx")
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
    });
    let mut req = get("https://good.test/refused");
    req.refusal_bytes = usize::MAX;
    let answer = client.guarded_fetch(req.clone()).await.unwrap();
    assert_eq!(answer.body.len(), 4096);
    assert!(answer.body.iter().all(|&b| b == b'x'));
    req.timeout = Duration::from_millis(200);
    assert_eq!(client.guarded_fetch(req).await.err(), Some(Timeout));
    server.await.unwrap();
}
