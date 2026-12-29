//! Shared guarded transport. A rejected response never crosses the scheduling boundary.
use crate::intake::*;
use invictus_providers::http::{Client, Request, Response};

const JSON: &[&str] = &["application/json"];
const CSV: &[&str] = &["text/csv", "application/octet-stream", "text/xml"];

pub(in crate::intake) fn request(url: impl Into<String>, types: &[&str], max: usize) -> Request {
    let mut req = Request::get(url, types);
    req.max_bytes = max;
    req
}

fn json(response: &Response) -> Option<String> {
    (200..300).contains(&response.status).then(|| {
        String::from_utf8_lossy(&response.body)
            .trim_start_matches('\u{feff}')
            .to_owned()
    })
}

fn publication(response: &Response) -> Option<sanctions::File> {
    if response.status != 200 {
        return None;
    }
    Some(sanctions::File {
        publication: response.last_modified.clone()?,
        body: String::from_utf8_lossy(&response.body)
            .trim_start_matches('\u{feff}')
            .to_owned(),
    })
}

pub(in crate::intake) async fn pass(
    client: &Client,
    queue: &Intake,
    kind: &str,
    now_ms: i64,
    stop: &DrainCancellation,
) -> Result<(), Error> {
    match kind {
        "enrich" => {
            if let Some(lease) = queue.claim_enrich().await? {
                let slug: Option<String> = sqlx::query_scalar(
                    "SELECT n.slug FROM asset.tokens t JOIN network.chains n USING(chain_no)
                    WHERE n.caip2=$1 AND n.vm='evm' AND t.address=decode($2,'hex')",
                )
                .bind(lease.caip2())
                .bind(
                    lease
                        .address()
                        .strip_prefix("0x")
                        .ok_or(Error::InvalidConfig)?,
                )
                .fetch_optional(&queue.pool)
                .await?;
                let Some(slug) = slug else {
                    queue.retry_display(&lease).await?;
                    return Ok(());
                };
                let answers = declarations::read(client, &slug, lease.address()).await;
                queue.store_display(lease, answers).await?;
            }
            if !stop.stop_requested()
                && let SolanaJupiterClaim::Claimed { lease, .. } =
                    queue.claim_solana_jupiter().await?
            {
                let mint = lease.mint();
                let req = request(
                    format!("https://lite-api.jup.ag/tokens/v2/search?query={mint}"),
                    JSON,
                    1 << 20,
                );
                let (answers, launch) = tokio::join!(
                    declarations::read(client, "solana", mint),
                    client.guarded_fetch(req)
                );
                let result = match launch.as_deref() {
                    Ok(response) if (200..300).contains(&response.status) => {
                        JupiterRead::Body(&response.body)
                    }
                    Ok(response) if response.status != 429 && response.status < 500 => {
                        JupiterRead::Missing
                    }
                    _ => JupiterRead::Transient,
                };
                queue
                    .store_solana_results(
                        &lease,
                        answers,
                        result,
                        time::OffsetDateTime::now_utc().unix_timestamp(),
                    )
                    .await?;
            }
            Ok(())
        }
        "fx" => {
            service::fx_pass(
                queue,
                now_ms,
                stop,
                || time::OffsetDateTime::now_utc().unix_timestamp(),
                async |url| {
                    let response = client
                        .guarded_fetch(request(url, JSON, 1 << 20))
                        .await
                        .ok()?;
                    json(&response)
                },
            )
            .await
        }
        "sanctions" => {
            service::sanctions_pass(queue, now_ms, stop, async |url| {
                let response = client
                    .guarded_fetch(request(url, CSV, sanctions::MAX_BYTES))
                    .await
                    .ok()?;
                publication(&response)
            })
            .await
        }
        _ => Err(Error::InvalidConfig),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_complete_successful_publications_cross_the_boundary() {
        let request = request(sanctions::LIST, CSV, sanctions::MAX_BYTES);
        assert_eq!(request.max_bytes, 32 << 20);
        assert_eq!(request.content_types, CSV);
        let mut response = Response {
            status: 200,
            last_modified: None,
            retry_after_s: None,
            body: b"{}".to_vec(),
        };
        assert!(publication(&response).is_none());
        assert_eq!(json(&response).as_deref(), Some("{}"));
        response.last_modified = Some("Sat, 10 Jan 2026 12:34:56 GMT".into());
        assert!(publication(&response).is_some());
        for status in [206, 404, 429, 503] {
            response.status = status;
            assert!(publication(&response).is_none());
            if status >= 300 {
                assert!(json(&response).is_none())
            }
        }
        assert!(service::Service::new("fx,sanctions").is_ok());
    }
}
