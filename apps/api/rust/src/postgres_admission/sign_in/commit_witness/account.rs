//! Account payload from the same owner-scoped snapshot as the exact session
//! receipt and the persisted consent roster. This does not mount HTTP.
use super::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fmt::Write;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ConsentKind {
    Terms,
    Risk,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RequiredConsent {
    kind: ConsentKind,
    version: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AccountSettings {
    #[serde(rename = "open")]
    _open: bool,
    consents: Vec<RequiredConsent>,
}

type AccountWalletRow = (String, Vec<u8>, String, Option<String>, Option<String>);

impl CommittedSession<'_> {
    pub(in super::super) async fn account_payload(
        &self,
        pool: &PgPool,
    ) -> Result<Value, SignInRefusal> {
        self.proof.check_fresh()?;
        let mut tx = self.scoped_receipt_tx(pool, true).await?;
        self.require_exact_session(&mut tx).await?;
        let body = read_scoped(&mut tx, &self.principal).await?;
        tx.commit().await.map_err(db_unavailable)?;
        self.proof.check_fresh()?;
        Ok(body)
    }
}

pub(super) async fn read_scoped(
    tx: &mut Transaction<'static, Postgres>,
    principal: &str,
) -> Result<Value, SignInRefusal> {
    let settings: String =
        sqlx::query_scalar("SELECT value::text FROM system.settings WHERE key='api.account'")
            .fetch_one(&mut **tx)
            .await
            .map_err(db_unavailable)?;
    let settings: AccountSettings =
        serde_json::from_str(&settings).map_err(|_| SignInRefusal::Unavailable)?;
    if settings.consents.len() > 5
        || settings.consents.iter().any(|c| {
            c.version.is_empty()
                || c.version.len() > 32
                || !c
                    .version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
                || !c.url.starts_with('/')
                || c.url.starts_with("//")
                || c.url.contains('\\')
                || c.url.bytes().any(|b| b.is_ascii_control())
        })
    {
        return Err(SignInRefusal::Unavailable);
    }
    let enforced: bool = sqlx::query_scalar(
            "SELECT count(*)=3 AND bool_and(relrowsecurity AND relforcerowsecurity
              AND row_security_active(oid)) FROM pg_class
             WHERE oid IN ('users.identities'::regclass,'users.consents'::regclass,'wallet.wallets'::regclass)",
        ).fetch_one(&mut **tx).await.map_err(db_unavailable)?;
    if !enforced {
        return Err(SignInRefusal::Unavailable);
    }

    let (id, username, created, as_of): (String, Option<String>, i64, i64) = sqlx::query_as(
        "SELECT public_id,username,extract(epoch FROM created_at)::bigint,
                    floor(extract(epoch FROM transaction_timestamp()))::bigint
             FROM users.principals WHERE id=$1::text::uuid",
    )
    .bind(principal)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_unavailable)?;

    let identities: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT provider,CASE WHEN provider='wallet' THEN left(subject,80) ELSE '' END,
                    extract(epoch FROM linked_at)::bigint
             FROM users.identities WHERE principal_id=$1::text::uuid AND unlinked_at IS NULL
             ORDER BY linked_at,id LIMIT 10",
    )
    .bind(principal)
    .fetch_all(&mut **tx)
    .await
    .map_err(db_unavailable)?;

    let wallets: Vec<AccountWalletRow> = sqlx::query_as(
        "SELECT vm,address::bytea,kind,label,privy_wallet_id FROM wallet.wallets
             WHERE principal_id=$1::text::uuid AND removed_at IS NULL AND kind<>'watch'
             ORDER BY created_at,id LIMIT 10",
    )
    .bind(principal)
    .fetch_all(&mut **tx)
    .await
    .map_err(db_unavailable)?;
    let wallets: Vec<Value> = wallets.into_iter().map(wallet).collect::<Result<_, _>>()?;

    let accepted: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT DISTINCT ON (kind,text_version) kind,text_version,extract(epoch FROM given_at)::bigint
             FROM users.consents WHERE principal_id=$1::text::uuid AND withdrawn_at IS NULL
               AND kind IN ('terms','risk')
             ORDER BY kind,text_version,given_at LIMIT 20",
        ).bind(principal).fetch_all(&mut **tx).await.map_err(db_unavailable)?;

    let missing: Vec<i64> = sqlx::query_scalar(
            "SELECT req.ord FROM unnest($2::text[],$3::text[]) WITH ORDINALITY req(kind,text_version,ord)
             WHERE NOT EXISTS (SELECT 1 FROM users.consents c WHERE c.principal_id=$1::text::uuid
                AND c.withdrawn_at IS NULL AND c.kind=req.kind AND c.text_version=req.text_version)
             ORDER BY req.ord",
        ).bind(principal)
         .bind(settings.consents.iter().map(|c| match c.kind { ConsentKind::Terms => "terms", ConsentKind::Risk => "risk" }).collect::<Vec<_>>())
         .bind(settings.consents.iter().map(|c| c.version.as_str()).collect::<Vec<_>>())
         .fetch_all(&mut **tx).await.map_err(db_unavailable)?;

    if !unix(created) || !unix(as_of) {
        return Err(SignInRefusal::Unavailable);
    }
    let identities = identities
        .into_iter()
        .map(|(method, label, linked)| {
            if !unix(linked) {
                return Err(SignInRefusal::Unavailable);
            }
            // Zod counts UTF-16 code units. Don't split surrogate pairs.
            let label: String = label
                .chars()
                .scan(80usize, |rem, ch| {
                    *rem = rem.checked_sub(ch.len_utf16())?;
                    Some(ch)
                })
                .collect();
            Ok(json!({"method": method, "label": label, "linkedAt": linked}))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let consents = accepted
        .into_iter()
        .map(|(kind, version, given)| {
            if !unix(given) || version.encode_utf16().count() > 32 {
                return Err(SignInRefusal::Unavailable);
            }
            Ok(json!({"kind": kind, "version": version, "acceptedAt": given}))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let required = missing
        .into_iter()
        .map(|ord| {
            usize::try_from(ord - 1)
                .ok()
                .and_then(|i| settings.consents.get(i))
                .ok_or(SignInRefusal::Unavailable)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let body = json!({
        "id":id,"username":username,"picture":null,"mfa":null,
        "createdAt":created,"asOf":as_of,"identities":identities,
        "wallets":wallets,"consents":consents,"requiredConsents":required
    });
    Ok(body)
}

fn unix(seconds: i64) -> bool {
    (0..=9_007_199_254_740_991).contains(&seconds)
}

fn wallet((vm, bytes, kind, title, provider_id): AccountWalletRow) -> Result<Value, SignInRefusal> {
    let (family, address) = match (vm.as_str(), bytes.len()) {
        ("evm", 20) => {
            let mut text = String::with_capacity(42);
            text.push_str("0x");
            for b in bytes {
                write!(text, "{b:02x}").map_err(|_| SignInRefusal::Unavailable)?;
            }
            ("evm", text)
        }
        ("svm", 32) => ("solana", bs58::encode(bytes).into_string()),
        _ => return Err(SignInRefusal::Unavailable),
    };
    let (kind, provider_id) = match kind.as_str() {
        "linked" => ("linked", None),
        "embedded" | "imported" => ("embedded", provider_id),
        _ => return Err(SignInRefusal::Unavailable),
    };
    let name =
        title.unwrap_or_else(|| format!("{}…{}", &address[..6], &address[address.len() - 4..]));
    if name.is_empty()
        || name.encode_utf16().count() > 40
        || provider_id
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.encode_utf16().count() > 128)
    {
        return Err(SignInRefusal::Unavailable);
    }
    Ok(
        json!({"id":format!("{family}:{address}"),"family":family,"address":address,
              "kind":kind,"name":name,"privyWalletId":provider_id}),
    )
}
