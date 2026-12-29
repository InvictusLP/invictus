//! The operations of the public contract this router does not serve yet. Each answers 501, so a caller learns that the
//! operation exists and is not here, and porting one means taking it off this list (the parity harness checks both).
use axum::{Router, http::Method, routing::MethodFilter, routing::on};

use super::{State, http::Problem};

const UNSERVED: &[(&str, &str, &str)] = &[
    ("searchPools", "GET", "/v1/search"),
    (
        "quoteZap",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/zap-quote",
    ),
    ("streamLiveEvents", "GET", "/v1/live"),
    ("createSession", "POST", "/v1/session"),
    ("syncIdentities", "POST", "/v1/me/identities"),
    ("startStepUp", "POST", "/v1/me/step-up"),
    ("finishStepUp", "POST", "/v1/me/step-up/{id}"),
    ("createWallet", "POST", "/v1/me/wallets"),
    ("getRewards", "GET", "/v1/me/rewards"),
    ("createClaim", "POST", "/v1/me/rewards/claims"),
    ("submitOperation", "POST", "/v1/operations"),
    ("confirmOperation", "POST", "/v1/operations/{id}/confirm"),
    (
        "submitTransaction",
        "POST",
        "/v1/operations/{id}/transactions/{index}",
    ),
    ("replaceTransaction", "POST", "/v1/operations/{id}/attempts"),
];

pub(super) fn routes(mut router: Router<State>) -> Router<State> {
    for &(operation, method, path) in UNSERVED {
        let method = Method::from_bytes(method.as_bytes())
            .ok()
            .and_then(|method| MethodFilter::try_from(method).ok())
            .unwrap_or(MethodFilter::GET);
        router = router.route(
            path,
            on(method, move || async move {
                Problem::not_implemented(operation)
            }),
        );
    }
    router
}
