use invictus_api::admission::{
    AccessMode, AccountFacts, AccountStatus, AdmissionTransaction, Basis, InviteDigest,
    PriorInvitation, Redemption, Refusal, StorageUnavailable, WALLET_PAGE_SIZE, WalletCursor,
    WalletPage, WalletPageRequest, admit,
};
use std::{
    collections::VecDeque,
    future::{Future, ready},
    pin::pin,
    task::{Context, Poll, Waker},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Call {
    Account,
    Screen(WalletPageRequest),
    History,
    Redeem,
}

struct Scope {
    calls: Vec<Call>,
    facts: Result<AccountFacts, StorageUnavailable>,
    pages: VecDeque<Result<WalletPage, StorageUnavailable>>,
    history: Result<PriorInvitation, StorageUnavailable>,
    redemption: Result<Redemption, StorageUnavailable>,
}

impl Scope {
    fn new(pages: impl IntoIterator<Item = WalletPage>) -> Self {
        Self {
            calls: Vec::new(),
            facts: Ok(AccountFacts {
                status: AccountStatus::Active,
                blocking_suspension: false,
            }),
            pages: pages.into_iter().map(Ok).collect(),
            history: Ok(PriorInvitation::None),
            redemption: Ok(Redemption::NotRedeemed),
        }
    }
}

impl AdmissionTransaction for Scope {
    fn account(&mut self) -> impl Future<Output = Result<AccountFacts, StorageUnavailable>> + Send {
        self.calls.push(Call::Account);
        ready(self.facts)
    }

    fn screen_wallets(
        &mut self,
        request: WalletPageRequest,
    ) -> impl Future<Output = Result<WalletPage, StorageUnavailable>> + Send {
        self.calls.push(Call::Screen(request));
        ready(self.pages.pop_front().expect("unexpected query"))
    }

    fn prior_invitation(
        &mut self,
    ) -> impl Future<Output = Result<PriorInvitation, StorageUnavailable>> + Send {
        self.calls.push(Call::History);
        ready(self.history)
    }

    fn redeem_invitation(
        &mut self,
        digest: &InviteDigest,
    ) -> impl Future<Output = Result<Redemption, StorageUnavailable>> + Send {
        assert!(digest.as_bytes() == &[3; 32]);
        self.calls.push(Call::Redeem);
        ready(self.redemption)
    }
}

fn cursor(mark: u8) -> WalletCursor {
    WalletCursor::from_db_uuid([mark; 16])
}

fn page(count: u16, last: Option<u8>, allow: bool) -> WalletPage {
    WalletPage {
        count,
        last: last.map(cursor),
        has_sanctioned_address: false,
        has_ban_rule: false,
        has_allow_rule: allow,
    }
}

// Cases use only ready in-memory effects. No production executor is emulated.
fn run_ready<F: Future>(f: F) -> F::Output {
    match pin!(f).poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(result) => result,
        Poll::Pending => panic!("in-memory fixture unexpectedly pending"),
    }
}

#[test]
fn inactive_or_held_accounts_are_refused_before_wallets_or_invitation() {
    let invite = InviteDigest::from_sha256([3; 32]);
    for (status, hold) in [
        (AccountStatus::Suspended, false),
        (AccountStatus::Closed, false),
        (AccountStatus::Erased, false),
        (AccountStatus::Active, true),
    ] {
        let mut scope = Scope::new([]);
        scope.facts = Ok(AccountFacts {
            status,
            blocking_suspension: hold,
        });
        assert!(matches!(
            run_ready(admit(&mut scope, AccessMode::Open, Some(&invite))),
            Err(Refusal::AccountUnavailable)
        ));
        assert_eq!(scope.calls, [Call::Account]);
    }
    assert_eq!(AccountStatus::try_from("active"), Ok(AccountStatus::Active));
    assert_eq!(AccountStatus::try_from("unknown"), Err(StorageUnavailable));
}

#[test]
fn late_ban_or_sanctions_override_open_allow_and_invite() {
    for mode in [AccessMode::Open, AccessMode::InviteOnly] {
        for sanctioned in [false, true] {
            let mut late = page(8, Some(12), false);
            late.has_sanctioned_address = sanctioned;
            late.has_ban_rule = !sanctioned;
            let mut scope = Scope::new([
                page(WALLET_PAGE_SIZE, Some(3), true),
                page(WALLET_PAGE_SIZE, Some(6), false),
                late,
            ]);
            scope.history = Ok(PriorInvitation::UsedByThisOwner);
            let code = InviteDigest::from_sha256([3; 32]);
            assert!(matches!(
                run_ready(admit(&mut scope, mode, Some(&code))),
                Err(Refusal::AccountUnavailable)
            ));
            assert_eq!(
                scope.calls,
                [
                    Call::Account,
                    Call::Screen(WalletPageRequest::First),
                    Call::Screen(WalletPageRequest::After(cursor(3))),
                    Call::Screen(WalletPageRequest::After(cursor(6))),
                ]
            );
        }
    }
}

#[test]
fn an_exact_full_page_requires_the_next_even_with_early_allow() {
    let mut scope = Scope::new([
        page(WALLET_PAGE_SIZE, Some(200), true),
        page(0, None, false),
    ]);
    let actual = run_ready(admit(&mut scope, AccessMode::InviteOnly, None))
        .ok()
        .unwrap();
    assert_eq!(actual.basis(), Basis::AllowRule);
    let same_tx = actual.into_scope();
    assert_eq!(
        same_tx.calls,
        [
            Call::Account,
            Call::Screen(WalletPageRequest::First),
            Call::Screen(WalletPageRequest::After(cursor(200))),
        ]
    );
}

#[test]
fn first_page_allow_is_available_even_for_zero_wallets() {
    for (mode, expected) in [
        (AccessMode::Open, Basis::Open),
        (AccessMode::InviteOnly, Basis::AllowRule),
    ] {
        let mut scope = Scope::new([page(0, None, true)]);
        scope.history = Err(StorageUnavailable); // An unused dependency must not be consulted.
        let actual = run_ready(admit(&mut scope, mode, None)).ok().unwrap();
        assert_eq!(actual.basis(), expected);
        assert_eq!(
            actual.into_scope().calls,
            [Call::Account, Call::Screen(WalletPageRequest::First)]
        );
    }
}

#[test]
fn prior_owner_reentry_does_not_consume_a_second_invitation() {
    let mut scope = Scope::new([page(0, None, false)]);
    scope.history = Ok(PriorInvitation::UsedByThisOwner);
    scope.redemption = Err(StorageUnavailable);
    let code = InviteDigest::from_sha256([3; 32]);
    let actual = run_ready(admit(&mut scope, AccessMode::InviteOnly, Some(&code)))
        .ok()
        .unwrap();
    assert_eq!(actual.basis(), Basis::PriorInvitation);
    assert_eq!(
        actual.into_scope().calls,
        [
            Call::Account,
            Call::Screen(WalletPageRequest::First),
            Call::History
        ]
    );
}

#[test]
fn invitation_requires_a_single_atomic_storage_receipt() {
    let code = InviteDigest::from_sha256([3; 32]);
    for (present, receipt, expected) in [
        (
            false,
            Ok(Redemption::RedeemedOnce),
            Err(Refusal::InvitationRequired),
        ),
        (
            true,
            Ok(Redemption::NotRedeemed),
            Err(Refusal::InvitationRequired),
        ),
        (
            true,
            Err(StorageUnavailable),
            Err(Refusal::StorageUnavailable),
        ),
        (
            true,
            Ok(Redemption::RedeemedOnce),
            Ok(Basis::InvitationRedeemed),
        ),
    ] {
        let mut scope = Scope::new([page(0, None, false)]);
        scope.redemption = receipt;
        let actual = run_ready(admit(
            &mut scope,
            AccessMode::InviteOnly,
            present.then_some(&code),
        ))
        .map(|admitted| admitted.basis());
        assert_eq!(actual, expected);
        assert_eq!(
            scope.calls.last(),
            Some(&if present { Call::Redeem } else { Call::History })
        );
    }
}

#[test]
fn missing_dependency_or_nonadvancing_page_cannot_admit() {
    let first = page(WALLET_PAGE_SIZE, Some(12), true);
    for wrong in [
        page(1, None, false),
        page(0, Some(13), false),
        page(0, None, true),
        page(WALLET_PAGE_SIZE + 1, Some(13), false),
        page(1, Some(12), false),
        page(1, Some(11), true),
    ] {
        let mut scope = Scope::new([first, wrong]);
        assert!(matches!(
            run_ready(admit(&mut scope, AccessMode::Open, None)),
            Err(Refusal::StorageUnavailable)
        ));
    }
    let mut scope = Scope::new([first]);
    scope.pages.push_back(Err(StorageUnavailable));
    assert!(matches!(
        run_ready(admit(&mut scope, AccessMode::Open, None)),
        Err(Refusal::StorageUnavailable)
    ));
    let mut scope = Scope::new([page(0, None, false)]);
    scope.history = Err(StorageUnavailable);
    assert!(matches!(
        run_ready(admit(&mut scope, AccessMode::InviteOnly, None)),
        Err(Refusal::StorageUnavailable)
    ));
}
