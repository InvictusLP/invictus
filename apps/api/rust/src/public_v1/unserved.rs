//! The operations of the public contract this router does not serve yet. Each answers 501, so a caller learns that the
//! operation exists and is not here, and porting one means taking it off this list (the parity harness checks both).
use axum::{Router, http::Method, routing::MethodFilter, routing::on};

use super::{State, http::Problem};

const UNSERVED: &[(&str, &str, &str)] = &[
    ("searchPools", "GET", "/v1/search"),
    (
        "getPool",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}",
    ),
    (
        "listPoolCandles",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/candles",
    ),
    (
        "getPoolDepth",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/depth",
    ),
    (
        "getPoolAnalytics",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/analytics",
    ),
    (
        "estimatePoolRange",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/range-estimate",
    ),
    (
        "quoteZap",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/zap-quote",
    ),
    (
        "quoteSwap",
        "GET",
        "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/swap-quote",
    ),
    ("streamLiveEvents", "GET", "/v1/live"),
    ("createSession", "POST", "/v1/session"),
    ("deleteSession", "DELETE", "/v1/session"),
    ("getMe", "GET", "/v1/me"),
    ("syncIdentities", "POST", "/v1/me/identities"),
    ("acceptConsent", "POST", "/v1/me/consents"),
    ("listSessions", "GET", "/v1/me/sessions"),
    ("endOtherSessions", "DELETE", "/v1/me/sessions"),
    ("revokeSession", "DELETE", "/v1/me/sessions/{id}"),
    ("startStepUp", "POST", "/v1/me/step-up"),
    ("finishStepUp", "POST", "/v1/me/step-up/{id}"),
    ("getSettings", "GET", "/v1/me/settings"),
    ("updateSettings", "PATCH", "/v1/me/settings"),
    ("getProfile", "GET", "/v1/me/profile"),
    ("checkHandle", "GET", "/v1/me/handles/check"),
    ("claimUsername", "POST", "/v1/me/profile/username"),
    ("listWallets", "GET", "/v1/me/wallets"),
    ("createWallet", "POST", "/v1/me/wallets"),
    ("renameWallet", "PATCH", "/v1/me/wallets/{id}"),
    ("removeWallet", "DELETE", "/v1/me/wallets/{id}"),
    ("listApprovals", "GET", "/v1/me/wallets/{id}/approvals"),
    ("listPositions", "GET", "/v1/me/positions"),
    ("getPositionReplay", "GET", "/v1/me/positions/{id}/replay"),
    ("getPortfolioSummary", "GET", "/v1/me/portfolio/summary"),
    (
        "getPortfolioPerformance",
        "GET",
        "/v1/me/portfolio/performance",
    ),
    ("listPortfolioHistory", "GET", "/v1/me/portfolio/history"),
    ("getPortfolioCalendar", "GET", "/v1/me/portfolio/calendar"),
    ("getRewards", "GET", "/v1/me/rewards"),
    ("listReferred", "GET", "/v1/me/rewards/referred"),
    ("listClaims", "GET", "/v1/me/rewards/claims"),
    ("createClaim", "POST", "/v1/me/rewards/claims"),
    ("listLeaderboard", "GET", "/v1/me/rewards/leaderboard"),
    ("claimReferralCode", "POST", "/v1/me/rewards/code"),
    ("submitOperation", "POST", "/v1/operations"),
    ("listOperations", "GET", "/v1/operations"),
    ("getOperation", "GET", "/v1/operations/{id}"),
    ("abandonOperation", "DELETE", "/v1/operations/{id}"),
    ("confirmOperation", "POST", "/v1/operations/{id}/confirm"),
    (
        "submitTransaction",
        "POST",
        "/v1/operations/{id}/transactions/{index}",
    ),
    ("replaceTransaction", "POST", "/v1/operations/{id}/attempts"),
    ("listAlertRules", "GET", "/v1/me/alerts"),
    ("createAlertRule", "POST", "/v1/me/alerts"),
    ("updateAlertRule", "PATCH", "/v1/me/alerts/{id}"),
    ("deleteAlertRule", "DELETE", "/v1/me/alerts/{id}"),
    ("listInbox", "GET", "/v1/me/inbox"),
    ("markInboxRead", "PATCH", "/v1/me/inbox"),
    (
        "createTelegramLinkCode",
        "POST",
        "/v1/me/telegram/link-code",
    ),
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
