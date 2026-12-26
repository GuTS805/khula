#![cfg(test)]
extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, EnvTestConfig, Events as _, IssuerFlags, Ledger, MockAuth, MockAuthInvoke,
        StellarAssetContract,
    },
    token::StellarAssetClient,
    Event as _, IntoVal,
};
use std::vec::Vec as StdVec;

const HOUR: u64 = 3_600;
const DAY: u64 = 86_400;
const T0: u64 = 1_800_000_000;
const CODES: u32 = 4;
const BOND: i128 = 10_000;
const RATE: i128 = 250;
const INSTALLMENT: i128 = 1_000;
const PRINCIPAL: i128 = 10_000;
const PERIOD: u64 = 30 * DAY;

struct Setup {
    env: Env,
    client: KhulaClient<'static>,
    asset: StellarAssetContract,
    token: TokenClient<'static>,
    lender: Address,
    borrower: Address,
    signer: SigningKey,
    fleet: u64,
    loan: u64,
    /// chain[0] is the lender's secret end, chain[CODES] is the tip.
    chain: StdVec<BytesN<16>>,
}

fn policy() -> Policy {
    Policy {
        lock_after: 30 * DAY,
        full_after: 60 * DAY,
        notice_period: 7 * DAY,
        unlock_window: HOUR,
        late_unit: HOUR,
        comp_per_unit: RATE,
        reserve_units: 24,
    }
}

fn make_chain(env: &Env, seed: u8) -> StdVec<BytesN<16>> {
    let mut chain = std::vec![BytesN::from_array(env, &[seed; 16])];
    for i in 0..CODES as usize {
        let next = hash_code(env, &chain[i]);
        chain.push(next);
    }
    chain
}

fn terms(chain: &[BytesN<16>]) -> Terms {
    Terms {
        principal: PRINCIPAL,
        installment: INSTALLMENT,
        count: 12,
        period: PERIOD,
        tip: chain[CODES as usize].clone(),
        codes: CODES,
    }
}

impl Setup {
    fn new() -> Self {
        Self::with(policy(), BOND)
    }

    fn with(policy: Policy, bond: i128) -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        env.ledger().set_timestamp(T0);
        let client = KhulaClient::new(&env, &env.register(Khula, ()));
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let token = TokenClient::new(&env, &asset.address());
        let lender = Address::generate(&env);
        let borrower = Address::generate(&env);
        let mint = StellarAssetClient::new(&env, &asset.address());
        mint.mint(&lender, &100_000);
        mint.mint(&borrower, &100_000);

        let signer = SigningKey::from_bytes(&[7; 32]);
        let signer_key = BytesN::from_array(&env, &signer.verifying_key().to_bytes());
        let (fleet, loan) = (70, 80);
        client.create_fleet(
            &fleet,
            &lender,
            &asset.address(),
            &policy,
            &Some(signer_key),
        );
        if bond > 0 {
            client.deposit_bond(&lender, &fleet, &bond);
        }
        let chain = make_chain(&env, 1);
        client.offer_loan(&loan, &fleet, &borrower, &terms(&chain));
        client.accept_loan(&loan);
        Setup {
            env,
            client,
            asset,
            token,
            lender,
            borrower,
            signer,
            fleet,
            loan,
            chain,
        }
    }

    fn at(&self, t: u64) {
        self.env.ledger().set_timestamp(t);
    }

    fn skip(&self, seconds: u64) {
        self.at(self.env.ledger().timestamp() + seconds);
    }

    fn code(&self, nth: u32) -> BytesN<16> {
        self.chain[(CODES - nth) as usize].clone()
    }

    /// First instalment missed, notice posted, locked as early as allowed.
    fn lock(&self) {
        self.at(T0 + PERIOD + 1);
        self.client.post_notice(&self.loan);
        self.at(T0 + PERIOD + 30 * DAY);
        self.client.lock(&self.loan);
    }

    /// Locks, then the borrower pays everything overdue.
    fn lock_and_pay(&self) {
        self.lock();
        self.client.pay(&self.borrower, &self.loan, &1);
        assert_eq!(self.status(), Status::UnlockPending);
    }

    /// A second device in the same fleet, overdue at the same time.
    fn second_loan(&self) -> u64 {
        let id = self.loan + 1;
        let chain = make_chain(&self.env, 2);
        self.client
            .offer_loan(&id, &self.fleet, &self.borrower, &terms(&chain));
        self.client.accept_loan(&id);
        id
    }

    fn status(&self) -> Status {
        self.client.get_loan(&self.loan).status
    }

    fn sign(&self, paid_before: u32, count: u32) -> BytesN<64> {
        let message = self
            .client
            .receipt_message(&self.loan, &paid_before, &count);
        let bytes: StdVec<u8> = message.iter().collect();
        BytesN::from_array(&self.env, &self.signer.sign(&bytes).to_bytes())
    }

    /// Every token in the contract belongs to someone.
    fn check_books(&self) {
        let fleet = self.client.get_fleet(&self.fleet);
        let loan = self.client.get_loan(&self.loan);
        assert_eq!(
            self.token.balance(&self.client.address),
            fleet.bond + fleet.collected + loan.credit
        );
        assert!(fleet.reserved >= 0 && fleet.reserved <= fleet.bond);
        assert_eq!(fleet.reserved, loan.reserve);
        assert_eq!(fleet.owed, loan.owed);
        assert!(loan.comp_total <= loan.terms.principal);
        assert_eq!(fleet.pending, (loan.status == Status::UnlockPending) as u32);
        let record = self.client.get_record(&self.lender);
        assert_eq!(record.waiting, fleet.pending);
        assert_eq!(record.compensation, loan.comp_total);
        assert!(record.on_time + record.late + record.waiting <= record.locks);
    }
}

// ------------------------------------------------------------- the four cases

#[test]
fn case_1_unlock_in_time_costs_nothing() {
    let s = Setup::new();
    s.lock_and_pay();
    assert!(s.client.is_locked(&s.loan));
    let before = s.token.balance(&s.borrower);
    s.skip(HOUR); // the last allowed second
    s.client.unlock(&s.loan, &s.code(1));
    assert!(!s.client.is_locked(&s.loan));
    assert_eq!(s.token.balance(&s.borrower), before);
    let fleet = s.client.get_fleet(&s.fleet);
    assert_eq!((fleet.bond, fleet.reserved), (BOND, 0));
    s.check_books();
}

#[test]
fn case_2_late_unlock_pays_the_borrower() {
    let s = Setup::new();
    s.lock_and_pay();
    let before = s.token.balance(&s.borrower);
    s.skip(HOUR + 2 * HOUR + 1); // two full hours late, third started
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.token.balance(&s.borrower), before + 3 * RATE);
    assert_eq!(s.client.get_fleet(&s.fleet).bond, BOND - 3 * RATE);
    assert_eq!(s.status(), Status::Active);
    s.check_books();
}

#[test]
fn case_3_early_lock_is_refused() {
    let s = Setup::new();
    let try_lock = || s.client.try_lock(&s.loan);
    assert_eq!(try_lock(), Err(Ok(Error::NotOverdue)));
    s.at(T0 + PERIOD); // due now, not overdue yet
    assert_eq!(try_lock(), Err(Ok(Error::NotOverdue)));
    assert_eq!(
        s.client.try_post_notice(&s.loan),
        Err(Ok(Error::NotOverdue))
    );
    s.at(T0 + PERIOD + 1);
    s.client.post_notice(&s.loan);
    s.at(T0 + PERIOD + 30 * DAY - 1); // one second early
    assert_eq!(try_lock(), Err(Ok(Error::LockTooEarly)));
    assert!(!s.client.is_locked(&s.loan));
    s.skip(1);
    s.client.lock(&s.loan);
    assert!(s.client.is_locked(&s.loan));
}

#[test]
fn case_4_fake_code_is_refused() {
    let s = Setup::new();
    s.lock_and_pay();
    let fake = BytesN::from_array(&s.env, &[9; 16]);
    let wrong = Err(Ok(Error::WrongCode));
    assert_eq!(s.client.try_unlock(&s.loan, &fake), wrong);
    // The public tip and a code further down the chain are not the next code.
    assert_eq!(s.client.try_unlock(&s.loan, &s.code(0)), wrong);
    assert_eq!(s.client.try_unlock(&s.loan, &s.code(2)), wrong);
    assert!(s.client.is_locked(&s.loan));
    s.client.unlock(&s.loan, &s.code(1));
}

// --------------------------------------------------------------- compensation

#[test]
fn a_silent_lender_still_pays() {
    let s = Setup::new();
    s.lock_and_pay();
    let before = s.token.balance(&s.borrower);
    assert_eq!(s.client.try_claim(&s.loan), Err(Ok(Error::NothingToClaim)));
    s.skip(HOUR + 5 * HOUR);
    assert_eq!(s.client.claim(&s.loan), 5 * RATE);
    // The same hours are never paid twice.
    assert_eq!(s.client.try_claim(&s.loan), Err(Ok(Error::NothingToClaim)));
    assert!(s.client.is_locked(&s.loan));
    s.skip(2 * HOUR);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.token.balance(&s.borrower), before + 7 * RATE);
    s.check_books();
}

#[test]
fn compensation_stops_at_the_principal() {
    let s = Setup::with(policy(), 50_000);
    s.lock_and_pay();
    s.skip(400 * DAY);
    assert_eq!(s.client.claim(&s.loan), PRINCIPAL);
    s.skip(400 * DAY);
    assert_eq!(s.client.try_claim(&s.loan), Err(Ok(Error::NothingToClaim)));
    s.client.unlock(&s.loan, &s.code(1));
    s.check_books();
    // With the cap used up a new lock would be free of risk, so it is refused.
    s.client.post_notice(&s.loan);
    s.skip(30 * DAY);
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::CapReached)));
}

#[test]
fn shortfall_is_remembered_and_paid_after_a_top_up() {
    let s = Setup::with(policy(), 24 * RATE);
    s.lock_and_pay();
    let before = s.token.balance(&s.borrower);
    s.skip(HOUR + 30 * HOUR);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.token.balance(&s.borrower), before + 24 * RATE);
    assert_eq!(s.client.get_loan(&s.loan).owed, 6 * RATE);
    s.check_books();

    s.client.deposit_bond(&s.lender, &s.fleet, &BOND);
    assert_eq!(
        s.client.try_withdraw_bond(&s.fleet, &1),
        Err(Ok(Error::BondInUse))
    );
    assert_eq!(s.client.claim(&s.loan), 6 * RATE);
    s.client.withdraw_bond(&s.fleet, &1);
    s.check_books();
}

#[test]
fn frozen_borrower_account_cannot_block_the_unlock() {
    let s = Setup::new();
    s.lock_and_pay();
    s.asset.issuer().set_flag(IssuerFlags::RevocableFlag);
    let admin = StellarAssetClient::new(&s.env, &s.asset.address());
    admin.set_authorized(&s.borrower, &false);
    s.skip(3 * HOUR);
    s.client.unlock(&s.loan, &s.code(1));
    assert!(!s.client.is_locked(&s.loan));
    assert_eq!(s.client.get_loan(&s.loan).credit, 2 * RATE);
    s.check_books();
    // The lender's remaining bond is not frozen with it.
    s.client.withdraw_bond(&s.fleet, &1);
    admin.set_authorized(&s.borrower, &true);
    assert_eq!(s.client.claim(&s.loan), 2 * RATE);
    s.check_books();
}

#[test]
fn unlocking_before_payment_is_free() {
    let s = Setup::new();
    s.lock();
    s.skip(10 * DAY);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.status(), Status::Active);
    assert_eq!(s.client.get_fleet(&s.fleet).bond, BOND);
    s.check_books();
}

// ----------------------------------------------------------------------- bond

#[test]
fn lock_needs_a_bond_behind_it() {
    let s = Setup::with(policy(), 24 * RATE - 1);
    s.at(T0 + PERIOD + 1);
    s.client.post_notice(&s.loan);
    s.skip(30 * DAY);
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::InsufficientBond)));
    s.client.deposit_bond(&s.lender, &s.fleet, &1);
    s.client.lock(&s.loan);
    s.check_books();
}

#[test]
fn the_same_money_cannot_back_two_locks() {
    let s = Setup::with(policy(), 2 * 24 * RATE - 1);
    let second = s.second_loan();
    s.lock();
    s.client.post_notice(&second);
    s.skip(7 * DAY);
    let refused = s.client.try_lock(&second);
    assert_eq!(refused, Err(Ok(Error::InsufficientBond)));
    s.client.deposit_bond(&s.lender, &s.fleet, &1);
    s.client.lock(&second);
    let fleet = s.client.get_fleet(&s.fleet);
    assert_eq!((fleet.bond, fleet.reserved), (48 * RATE, 48 * RATE));
}

#[test]
fn a_lender_in_debt_cannot_lock_another_device() {
    let s = Setup::with(policy(), 24 * RATE);
    let second = s.second_loan();
    s.lock_and_pay();
    s.client.post_notice(&second);
    s.skip(7 * DAY); // far more late hours than the bond can pay for
    s.client.unlock(&s.loan, &s.code(1));
    assert!(s.client.get_fleet(&s.fleet).owed > 0);
    assert_eq!(s.client.try_lock(&second), Err(Ok(Error::BondInUse)));

    s.client.deposit_bond(&s.lender, &s.fleet, &50_000);
    s.client.claim(&s.loan);
    s.client.lock(&second);
}

#[test]
fn bond_cannot_be_pulled_from_under_a_locked_device() {
    let s = Setup::new();
    s.lock();
    let free = BOND - 24 * RATE;
    assert_eq!(
        s.client.try_withdraw_bond(&s.fleet, &(free + 1)),
        Err(Ok(Error::InsufficientBond))
    );
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(
        s.client.try_withdraw_bond(&s.fleet, &1),
        Err(Ok(Error::BondInUse))
    );
    s.client.unlock(&s.loan, &s.code(1));
    s.client.withdraw_bond(&s.fleet, &BOND);
    s.check_books();
}

// -------------------------------------------------------------- notice, codes

#[test]
fn a_lock_starts_limited_and_becomes_full_after_60_days() {
    let s = Setup::new();
    let due = T0 + PERIOD;
    let level = || s.client.lock_level(&s.loan);
    assert_eq!(level(), LockLevel::Open);
    s.lock();
    assert_eq!(level(), LockLevel::Limited);
    s.at(due + 60 * DAY - 1);
    assert_eq!(level(), LockLevel::Limited);
    s.at(due + 60 * DAY);
    assert_eq!(level(), LockLevel::Full);

    // Two instalments are overdue. Paying one leaves a debt of 30 days.
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(s.status(), Status::Locked);
    assert_eq!(level(), LockLevel::Limited);
    s.skip(30 * DAY);
    assert_eq!(level(), LockLevel::Full);

    // Paying the rest eases the lock before the lender does anything.
    s.client.pay(&s.borrower, &s.loan, &2);
    assert_eq!(s.status(), Status::UnlockPending);
    assert_eq!(level(), LockLevel::Limited);
    s.skip(90 * DAY);
    assert_eq!(level(), LockLevel::Limited);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(level(), LockLevel::Open);
    assert_eq!(s.client.try_lock_level(&99), Err(Ok(Error::NotFound)));
}

#[test]
fn notice_must_come_first_and_have_time_to_work() {
    let s = Setup::new();
    s.at(T0 + PERIOD + 40 * DAY);
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::NoticeRequired)));
    s.client.post_notice(&s.loan);
    assert_eq!(
        s.client.try_post_notice(&s.loan),
        Err(Ok(Error::NoticeAlreadyPosted))
    );
    s.skip(7 * DAY - 1);
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::NoticeTooRecent)));
    s.skip(1);
    s.client.lock(&s.loan);
}

#[test]
fn paying_clears_the_notice() {
    let s = Setup::new();
    s.at(T0 + PERIOD + DAY);
    s.client.post_notice(&s.loan);
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(s.client.get_loan(&s.loan).notice_at, None);
    s.at(T0 + 2 * PERIOD + 30 * DAY);
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::NoticeRequired)));
}

#[test]
fn partial_payment_keeps_the_lock_and_does_not_start_the_clock() {
    let s = Setup::new();
    s.lock();
    s.at(T0 + 2 * PERIOD + 1); // two instalments overdue now
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(s.status(), Status::Locked);
    s.skip(5 * HOUR);
    assert_eq!(s.client.try_claim(&s.loan), Err(Ok(Error::NothingToClaim)));
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(s.status(), Status::UnlockPending);
    s.check_books();
}

#[test]
fn each_lock_uses_a_fresh_code_until_none_are_left() {
    let s = Setup::new();
    for nth in 1..=CODES {
        let due = T0 + PERIOD * nth as u64;
        s.at(s.env.ledger().timestamp().max(due + 1));
        s.client.post_notice(&s.loan);
        s.at((due + 30 * DAY).max(s.env.ledger().timestamp() + 7 * DAY));
        s.client.lock(&s.loan);
        if nth > 1 {
            assert_eq!(
                s.client.try_unlock(&s.loan, &s.code(nth - 1)),
                Err(Ok(Error::WrongCode))
            );
        }
        s.client.unlock(&s.loan, &s.code(nth));
        s.client.pay(&s.borrower, &s.loan, &1);
        s.check_books();
    }
    s.skip(60 * DAY);
    if s.client.get_loan(&s.loan).notice_at.is_none() {
        s.client.post_notice(&s.loan);
    }
    s.skip(7 * DAY);
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::NoCodesLeft)));
}

// ------------------------------------------------------------------- payments

#[test]
fn a_fully_paid_device_can_never_be_locked() {
    let s = Setup::new();
    s.client.pay(&s.borrower, &s.loan, &12);
    assert_eq!(s.status(), Status::Closed);
    s.skip(1000 * DAY);
    assert_eq!(
        s.client.try_post_notice(&s.loan),
        Err(Ok(Error::WrongStatus))
    );
    assert_eq!(s.client.try_lock(&s.loan), Err(Ok(Error::WrongStatus)));
    assert_eq!(
        s.client.try_pay(&s.borrower, &s.loan, &1),
        Err(Ok(Error::WrongStatus))
    );
}

#[test]
fn paying_everything_while_locked_closes_on_unlock() {
    let s = Setup::new();
    s.lock();
    s.client.pay(&s.borrower, &s.loan, &12);
    assert_eq!(s.status(), Status::UnlockPending);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.status(), Status::Closed);
    s.check_books();
}

#[test]
fn lender_collects_instalments_but_not_the_bond() {
    let s = Setup::new();
    s.client.pay(&s.borrower, &s.loan, &3);
    let before = s.token.balance(&s.lender);
    assert_eq!(s.client.collect(&s.fleet), 3 * INSTALLMENT);
    assert_eq!(s.token.balance(&s.lender), before + 3 * INSTALLMENT);
    assert_eq!(
        s.client.try_collect(&s.fleet),
        Err(Ok(Error::NothingToClaim))
    );
    assert_eq!(s.client.get_fleet(&s.fleet).bond, BOND);
    s.check_books();
}

#[test]
fn frozen_lender_account_cannot_block_a_payment() {
    let s = Setup::new();
    s.lock();
    s.asset.issuer().set_flag(IssuerFlags::RevocableFlag);
    StellarAssetClient::new(&s.env, &s.asset.address()).set_authorized(&s.lender, &false);
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(s.status(), Status::UnlockPending);
}

#[test]
fn wrong_payment_counts_are_refused() {
    let s = Setup::new();
    for count in [0, 13, u32::MAX] {
        assert_eq!(
            s.client.try_pay(&s.borrower, &s.loan, &count),
            Err(Ok(Error::InvalidAmount))
        );
    }
}

// ------------------------------------------------------------------- receipts

#[test]
fn nobody_can_pay_more_instalments_than_are_left() {
    let s = Setup::new();
    s.client.pay(&s.borrower, &s.loan, &1);
    let too_many = s.client.try_pay(&s.borrower, &s.loan, &12);
    assert_eq!(too_many, Err(Ok(Error::InvalidAmount)));
    s.client.pay(&s.borrower, &s.loan, &11);
    assert_eq!(s.status(), Status::Closed);
}

#[test]
fn paying_everything_long_after_the_last_due_date_starts_the_clock() {
    let s = Setup::new();
    s.lock();
    s.at(T0 + 20 * PERIOD);
    s.client.pay(&s.borrower, &s.loan, &12);
    assert_eq!(s.status(), Status::UnlockPending);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.status(), Status::Closed);
}

#[test]
fn signed_receipt_starts_the_clock() {
    let s = Setup::new();
    s.lock();
    let before = s.token.balance(&s.borrower);
    s.client.pay_with_receipt(&s.loan, &1, &s.sign(0, 1));
    assert_eq!(s.status(), Status::UnlockPending);
    assert_eq!(s.token.balance(&s.borrower), before);
    s.skip(3 * HOUR);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.token.balance(&s.borrower), before + 2 * RATE);
    s.check_books();
}

#[test]
fn receipt_works_once_and_only_as_signed() {
    let s = Setup::new();
    let receipt = s.sign(0, 1);
    assert!(s
        .client
        .try_pay_with_receipt(&s.loan, &2, &receipt)
        .is_err());
    let forged = BytesN::from_array(
        &s.env,
        &SigningKey::from_bytes(&[8; 32]).sign(b"x").to_bytes(),
    );
    assert!(s.client.try_pay_with_receipt(&s.loan, &1, &forged).is_err());
    let other = 81;
    s.client.offer_loan(
        &other,
        &s.fleet,
        &s.borrower,
        &terms(&make_chain(&s.env, 2)),
    );
    s.client.accept_loan(&other);
    assert!(s.client.try_pay_with_receipt(&other, &1, &receipt).is_err());

    s.client.pay_with_receipt(&s.loan, &1, &receipt);
    assert!(s
        .client
        .try_pay_with_receipt(&s.loan, &1, &receipt)
        .is_err());
    assert_eq!(s.client.get_loan(&s.loan).paid, 1);
}

#[test]
fn receipts_need_a_signer() {
    let s = Setup::new();
    let (fleet, loan) = (71, 81);
    s.client
        .create_fleet(&fleet, &s.lender, &s.asset.address(), &policy(), &None);
    s.client
        .offer_loan(&loan, &fleet, &s.borrower, &terms(&make_chain(&s.env, 3)));
    s.client.accept_loan(&loan);
    assert_eq!(
        s.client.try_pay_with_receipt(&loan, &1, &s.sign(0, 1)),
        Err(Ok(Error::NoReceiptSigner))
    );
}

// -------------------------------------------------------------- lender record

fn record(locks: u32, on_time: u32, late: u32, waiting: u32, late_units: u64) -> Record {
    Record {
        locks,
        on_time,
        late,
        waiting,
        late_units,
        compensation: late_units as i128 * RATE,
    }
}

#[test]
fn the_record_follows_every_lock() {
    let s = Setup::new();
    let now = || s.client.get_record(&s.lender);
    assert_eq!(now(), record(0, 0, 0, 0, 0));
    s.lock();
    assert_eq!(now(), record(1, 0, 0, 0, 0));
    s.client.pay(&s.borrower, &s.loan, &1);
    assert_eq!(now(), record(1, 0, 0, 1, 0));
    s.skip(HOUR);
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(now(), record(1, 1, 0, 0, 0));

    // A second device in a new fleet adds to the same lender's record.
    let (fleet, loan) = (71, 81);
    let chain = make_chain(&s.env, 6);
    s.client
        .create_fleet(&fleet, &s.lender, &s.asset.address(), &policy(), &None);
    s.client.deposit_bond(&s.lender, &fleet, &BOND);
    s.client
        .offer_loan(&loan, &fleet, &s.borrower, &terms(&chain));
    s.client.accept_loan(&loan);
    s.skip(PERIOD + 1);
    s.client.post_notice(&loan);
    s.skip(30 * DAY - 1);
    s.client.lock(&loan);
    s.client.pay(&s.borrower, &loan, &1);
    s.skip(HOUR + 2 * HOUR);
    s.client.unlock(&loan, &chain[CODES as usize - 1]);
    assert_eq!(now(), record(2, 1, 1, 0, 2));
    assert_eq!(
        s.client.get_record(&s.borrower),
        record(0, 0, 0, 0, 0),
        "others have a clean record"
    );
}

#[test]
fn a_silent_lender_cannot_hide_in_the_record() {
    let s = Setup::new();
    s.lock_and_pay();
    s.skip(HOUR + 5 * HOUR);
    s.client.claim(&s.loan);
    assert_eq!(s.client.get_record(&s.lender), record(1, 0, 0, 1, 5));
}

#[test]
fn opening_before_payment_is_not_counted_as_on_time() {
    let s = Setup::new();
    s.lock();
    s.client.unlock(&s.loan, &s.code(1));
    assert_eq!(s.client.get_record(&s.lender), record(1, 0, 0, 0, 0));
}

#[test]
fn the_late_unit_can_be_shorter_than_an_hour() {
    let quick = Policy {
        unlock_window: 15,
        late_unit: 10,
        ..policy()
    };
    let s = Setup::with(quick, BOND);
    s.lock_and_pay();
    s.skip(15 + 21); // two full units late, third started
    assert_eq!(s.client.claim(&s.loan), 3 * RATE);
}

// --------------------------------------------------------- setup and authority

#[test]
fn nothing_binds_before_the_borrower_accepts() {
    let s = Setup::new();
    let loan = 81;
    s.client
        .offer_loan(&loan, &s.fleet, &s.borrower, &terms(&make_chain(&s.env, 4)));
    let wrong = Error::WrongStatus;
    s.skip(400 * DAY);
    assert_eq!(s.client.try_post_notice(&loan), Err(Ok(wrong)));
    assert_eq!(s.client.try_lock(&loan), Err(Ok(wrong)));
    assert_eq!(s.client.try_pay(&s.borrower, &loan, &1), Err(Ok(wrong)));
    s.client.accept_loan(&loan);
    assert_eq!(s.client.get_loan(&loan).start, T0 + 400 * DAY);
    assert_eq!(s.client.try_accept_loan(&loan), Err(Ok(wrong)));
}

#[test]
fn a_used_id_cannot_be_taken_over() {
    let s = Setup::new();
    let (fleet, loan) = (s.client.get_fleet(&s.fleet), s.client.get_loan(&s.loan));
    let stranger = Address::generate(&s.env);
    let taken = Err(Ok(Error::IdTaken));
    assert_eq!(
        s.client
            .try_create_fleet(&s.fleet, &stranger, &s.asset.address(), &policy(), &None),
        taken
    );
    assert_eq!(
        s.client
            .try_offer_loan(&s.loan, &s.fleet, &stranger, &terms(&s.chain)),
        taken
    );
    assert_eq!(s.client.get_fleet(&s.fleet), fleet);
    assert_eq!(s.client.get_loan(&s.loan), loan);
}

#[test]
fn bad_input_is_refused() {
    let s = Setup::new();
    let bad_policies = [
        Policy {
            comp_per_unit: 0,
            ..policy()
        },
        Policy {
            reserve_units: 0,
            ..policy()
        },
        Policy {
            late_unit: 0,
            ..policy()
        },
        Policy {
            late_unit: u64::MAX,
            ..policy()
        },
        Policy {
            full_after: u64::MAX,
            ..policy()
        },
        Policy {
            full_after: 30 * DAY - 1,
            ..policy()
        },
        Policy {
            notice_period: u64::MAX,
            ..policy()
        },
        Policy {
            unlock_window: u64::MAX,
            ..policy()
        },
    ];
    for p in bad_policies {
        assert_eq!(
            s.client
                .try_create_fleet(&71, &s.lender, &s.asset.address(), &p, &None),
            Err(Ok(Error::InvalidPolicy))
        );
    }
    let good = terms(&s.chain);
    let bad_terms = [
        Terms {
            principal: 0,
            ..good.clone()
        },
        Terms {
            installment: 0,
            ..good.clone()
        },
        Terms {
            installment: -1,
            ..good.clone()
        },
        Terms {
            count: 0,
            ..good.clone()
        },
        Terms {
            count: 121,
            ..good.clone()
        },
        Terms {
            period: 0,
            ..good.clone()
        },
        Terms {
            period: u64::MAX,
            ..good.clone()
        },
        Terms { codes: 0, ..good },
    ];
    for t in bad_terms {
        assert_eq!(
            s.client.try_offer_loan(&81, &s.fleet, &s.borrower, &t),
            Err(Ok(Error::InvalidTerms))
        );
    }
    for amount in [0, -5] {
        let bad = Error::InvalidAmount;
        assert_eq!(
            s.client.try_deposit_bond(&s.lender, &s.fleet, &amount),
            Err(Ok(bad))
        );
        assert_eq!(s.client.try_withdraw_bond(&s.fleet, &amount), Err(Ok(bad)));
    }
    assert_eq!(s.client.try_get_loan(&99), Err(Ok(Error::NotFound)));
    assert_eq!(s.client.try_get_fleet(&99), Err(Ok(Error::NotFound)));
}

#[test]
fn durations_up_to_ten_years_are_allowed() {
    let s = Setup::new();
    let ten_years = 10 * 365 * DAY;
    let create = |id: u64, duration: u64| {
        let p = Policy {
            lock_after: duration,
            full_after: duration,
            ..policy()
        };
        s.client
            .try_create_fleet(&id, &s.lender, &s.asset.address(), &p, &None)
    };
    assert_eq!(create(71, ten_years), Ok(Ok(())));
    assert_eq!(create(72, ten_years + 1), Err(Ok(Error::InvalidPolicy)));
}

#[test]
fn every_write_keeps_the_data_alive() {
    let s = Setup::new();
    let left = |key: &DataKey| {
        s.env.as_contract(&s.client.address, || {
            s.env.storage().persistent().get_ttl(key)
        })
    };
    let (fleet, loan) = (DataKey::Fleet(s.fleet), DataKey::Loan(s.loan));
    assert_eq!((left(&fleet), left(&loan)), (TTL_EXTEND, TTL_EXTEND));

    // 100 days later a write to the fleet renews the fleet, not the loan.
    let hundred_days = 100 * DAY_LEDGERS;
    s.env
        .ledger()
        .set_sequence_number(s.env.ledger().sequence() + hundred_days);
    s.client.deposit_bond(&s.lender, &s.fleet, &1);
    assert_eq!(left(&fleet), TTL_EXTEND);
    assert_eq!(left(&loan), TTL_EXTEND - hundred_days);
}

#[test]
fn only_the_lender_pays_the_rent_of_the_code() {
    let s = Setup::new();
    let left = || {
        s.env
            .as_contract(&s.client.address, || s.env.storage().instance().get_ttl())
    };
    // Lets the rent run for `days`, then returns what a call has added.
    let added_after = |days: u32, call: &dyn Fn()| {
        s.env
            .ledger()
            .set_sequence_number(s.env.ledger().sequence() + days * DAY_LEDGERS);
        let before = left();
        call();
        left() - before
    };
    let topped_up =
        |days: u32, call: &dyn Fn()| assert_eq!(added_after(days, call), days * DAY_LEDGERS);
    assert_eq!(left(), TTL_EXTEND);

    s.at(T0 + PERIOD + 1);
    topped_up(1, &|| s.client.post_notice(&s.loan));
    s.at(T0 + PERIOD + 30 * DAY);
    topped_up(2, &|| s.client.lock(&s.loan));

    let borrower = |call: &dyn Fn()| assert_eq!(added_after(5, call), 0);
    borrower(&|| s.client.pay(&s.borrower, &s.loan, &2));
    s.skip(3 * HOUR);
    borrower(&|| assert!(s.client.claim(&s.loan) > 0));
    borrower(&|| s.client.unlock(&s.loan, &s.code(1)));

    topped_up(0, &|| {}); // nothing is added by itself
    let owed = TTL_EXTEND - left();
    assert_eq!(owed, 15 * DAY_LEDGERS);
    s.client.collect(&s.fleet);
    assert_eq!(left(), TTL_EXTEND);
    topped_up(3, &|| {
        s.client
            .create_fleet(&71, &s.lender, &s.asset.address(), &policy(), &None)
    });
    topped_up(3, &|| {
        s.client
            .offer_loan(&81, &s.fleet, &s.borrower, &terms(&s.chain))
    });
}

#[test]
fn each_step_leaves_an_event() {
    let s = Setup::new();
    let id = s.client.address.clone();
    let loan_id = s.loan;
    let ours = || s.env.events().all().filter_by_contract(&id);

    let noticed = T0 + PERIOD + 1;
    s.at(noticed);
    s.client.post_notice(&loan_id);
    let at = noticed;
    assert_eq!(ours(), [NoticePosted { loan_id, at }.to_xdr(&s.env, &id)]);

    let at = T0 + PERIOD + 30 * DAY;
    s.at(at);
    s.client.lock(&loan_id);
    assert_eq!(ours(), [DeviceLocked { loan_id, at }.to_xdr(&s.env, &id)]);

    s.client.pay(&s.borrower, &loan_id, &1);
    let paid = PaymentRecorded {
        loan_id,
        count: 1,
        paid: 1,
        cured: true,
        at,
    };
    assert_eq!(ours(), [paid.to_xdr(&s.env, &id)]);

    let at = at + HOUR + 1;
    s.at(at);
    let code = s.code(1);
    s.client.unlock(&loan_id, &code);
    let compensated = CompensationPaid {
        loan_id,
        borrower: s.borrower.clone(),
        amount: RATE,
    };
    let unlocked = DeviceUnlocked { loan_id, code, at };
    assert_eq!(
        ours(),
        [
            compensated.to_xdr(&s.env, &id),
            unlocked.to_xdr(&s.env, &id)
        ]
    );
}

#[test]
fn strangers_cannot_act_for_the_lender_or_borrower() {
    let s = Setup::new();
    s.at(T0 + PERIOD + 1);
    s.client.post_notice(&s.loan);
    s.client.pay(&s.borrower, &s.loan, &1);
    s.at(T0 + 2 * PERIOD + 1);
    s.client.post_notice(&s.loan);
    s.skip(30 * DAY);
    let offered = 81;
    s.client.offer_loan(
        &offered,
        &s.fleet,
        &s.borrower,
        &terms(&make_chain(&s.env, 5)),
    );

    s.env.set_auths(&[]);
    assert!(s.client.try_lock(&s.loan).is_err());
    assert!(s.client.try_post_notice(&s.loan).is_err());
    assert!(s.client.try_withdraw_bond(&s.fleet, &1).is_err());
    assert!(s.client.try_collect(&s.fleet).is_err());
    assert!(s.client.try_accept_loan(&offered).is_err());
    assert!(s.client.try_pay(&s.borrower, &s.loan, &1).is_err());
    let t = terms(&s.chain);
    assert!(s
        .client
        .try_offer_loan(&82, &s.fleet, &s.borrower, &t)
        .is_err());
    assert!(s
        .client
        .try_create_fleet(&71, &s.lender, &s.asset.address(), &policy(), &None)
        .is_err());

    // The same lock goes through with the lender's own signature.
    s.client
        .mock_auths(&[MockAuth {
            address: &s.lender,
            invoke: &MockAuthInvoke {
                contract: &s.client.address,
                fn_name: "lock",
                args: (s.loan,).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .lock(&s.loan);
    assert!(s.client.is_locked(&s.loan));
}

// ------------------------------------------------------------ random sequences

/// Runs random calls and checks after each one that the books balance.
fn random_run(seed: u64) -> [u32; 3] {
    // A small reserve, so that long delays also run into free bond and debt.
    let small_reserve = Policy {
        reserve_units: 4,
        ..policy()
    };
    let s = Setup::with(small_reserve, 1_000 + (seed as i128 % 5) * 2_000);
    let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut roll = |n: u64| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x % n
    };
    let mut seen = [0u32; 3]; // locks, unlocks, claims
    for _ in 0..300 {
        match roll(9) {
            // Hours matter while the clock runs, days matter otherwise.
            0..=2 if s.status() == Status::UnlockPending => s.skip(roll(6 * HOUR)),
            0..=2 => s.skip(roll(20 * DAY)),
            3 => {
                let _ = s.client.try_post_notice(&s.loan);
            }
            4 => seen[0] += s.client.try_lock(&s.loan).is_ok() as u32,
            5 => {
                // Mostly pay what is overdue; paying far ahead ends the run early.
                let loan = s.client.get_loan(&s.loan);
                if is_overdue(&loan, s.env.ledger().timestamp()) || roll(20) == 0 {
                    let _ = s.client.try_pay(&s.borrower, &s.loan, &1);
                }
            }
            6 => {
                let left = s.client.get_loan(&s.loan).codes_left;
                // A slow lender, so that compensation has time to build up.
                if left > 0 && roll(5) == 0 {
                    let code = s.code(CODES - left + 1);
                    seen[1] += s.client.try_unlock(&s.loan, &code).is_ok() as u32;
                }
            }
            7 => seen[2] += s.client.try_claim(&s.loan).is_ok() as u32,
            _ => {
                let amount = roll(2_000) as i128 + 1;
                if roll(2) == 0 {
                    s.client.deposit_bond(&s.lender, &s.fleet, &amount);
                } else {
                    let _ = s.client.try_withdraw_bond(&s.fleet, &amount);
                }
            }
        }
        s.check_books();
    }
    seen
}

fn random_batch(first_seed: u64) {
    let mut total = [0u32; 3];
    for seed in first_seed..first_seed + 10 {
        for (sum, n) in total.iter_mut().zip(random_run(seed)) {
            *sum += n;
        }
    }
    // Guards against a batch that never reaches the interesting states.
    assert!(
        total.iter().all(|n| *n >= 5),
        "too little covered: {total:?}"
    );
}

// Four batches, so the test runner can run them side by side.
#[test]
fn books_balance_under_random_calls_a() {
    random_batch(1);
}

#[test]
fn books_balance_under_random_calls_b() {
    random_batch(11);
}

#[test]
fn books_balance_under_random_calls_c() {
    random_batch(21);
}

#[test]
fn books_balance_under_random_calls_d() {
    random_batch(31);
}
