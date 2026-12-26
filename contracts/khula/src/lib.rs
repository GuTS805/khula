#![no_std]
//! Khula: a device bought on instalments must open when you pay.
//!
//! A lender locks bond money in this contract. The contract refuses a lock that
//! comes too early or without notice. Once the borrower has paid what is
//! overdue, a clock starts. The lender stops it by publishing the unlock code,
//! which is also what opens the device. Every started late unit (an hour, say)
//! past the allowed window pays the borrower from the bond. The contract keeps a
//! public record of how each lender behaved.

mod types;

#[cfg(test)]
mod test;

pub use types::*;

use soroban_sdk::{
    contract, contractimpl, token::TokenClient, xdr::ToXdr, Address, Bytes, BytesN, Env,
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;
/// Upper bound for every configured duration, so due dates cannot overflow.
const MAX_DURATION: u64 = 10 * 365 * 86_400;
const MAX_INSTALLMENTS: u32 = 120;
const RECEIPT_DOMAIN: &[u8] = b"KHULA_RECEIPT_V1";

#[contract]
pub struct Khula;

#[contractimpl]
impl Khula {
    // ---------------------------------------------------------------- lender

    /// Opens a fleet. The policy can never be changed afterwards.
    ///
    /// The caller picks an unused `id`, best at random. A counter would make
    /// transactions sent at the same time fail, because each one must name the
    /// storage it touches before it runs.
    pub fn create_fleet(
        env: Env,
        id: u64,
        lender: Address,
        token: Address,
        policy: Policy,
        receipt_signer: Option<BytesN<32>>,
    ) -> Result<(), Error> {
        lender.require_auth();
        let durations_ok = policy.lock_after <= policy.full_after
            && policy.full_after <= MAX_DURATION
            && policy.notice_period <= MAX_DURATION
            && policy.unlock_window <= MAX_DURATION
            && policy.late_unit > 0
            && policy.late_unit <= MAX_DURATION;
        if !durations_ok || policy.comp_per_unit <= 0 || policy.reserve_units == 0 {
            return Err(Error::InvalidPolicy);
        }
        if env.storage().persistent().has(&DataKey::Fleet(id)) {
            return Err(Error::IdTaken);
        }
        let fleet = Fleet {
            lender: lender.clone(),
            token,
            policy,
            receipt_signer,
            bond: 0,
            reserved: 0,
            owed: 0,
            pending: 0,
            collected: 0,
        };
        save_fleet(&env, id, &fleet);
        pay_code_rent(&env);
        FleetCreated {
            fleet_id: id,
            lender,
        }
        .publish(&env);
        Ok(())
    }

    /// Adds bond money. Anyone may top up a fleet.
    pub fn deposit_bond(env: Env, from: Address, fleet_id: u64, amount: i128) -> Result<(), Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut fleet = load_fleet(&env, fleet_id)?;
        fleet.bond += amount;
        save_fleet(&env, fleet_id, &fleet);
        TokenClient::new(&env, &fleet.token).transfer(
            &from,
            env.current_contract_address(),
            &amount,
        );
        BondDeposited { fleet_id, amount }.publish(&env);
        Ok(())
    }

    /// Takes back bond money that no borrower can have a claim on.
    pub fn withdraw_bond(env: Env, fleet_id: u64, amount: i128) -> Result<(), Error> {
        let mut fleet = load_fleet(&env, fleet_id)?;
        fleet.lender.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        // Compensation can still grow while a paid-up device is locked.
        if fleet.pending > 0 || fleet.owed > 0 {
            return Err(Error::BondInUse);
        }
        if amount > fleet.bond - fleet.reserved {
            return Err(Error::InsufficientBond);
        }
        fleet.bond -= amount;
        save_fleet(&env, fleet_id, &fleet);
        TokenClient::new(&env, &fleet.token).transfer(
            &env.current_contract_address(),
            &fleet.lender,
            &amount,
        );
        BondWithdrawn { fleet_id, amount }.publish(&env);
        Ok(())
    }

    /// Sends collected instalments to the lender.
    ///
    /// Instalments are held here first so that a lender cannot make a payment
    /// fail, for example by dropping its trustline.
    pub fn collect(env: Env, fleet_id: u64) -> Result<i128, Error> {
        let mut fleet = load_fleet(&env, fleet_id)?;
        fleet.lender.require_auth();
        let amount = fleet.collected;
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        fleet.collected = 0;
        save_fleet(&env, fleet_id, &fleet);
        pay_code_rent(&env);
        TokenClient::new(&env, &fleet.token).transfer(
            &env.current_contract_address(),
            &fleet.lender,
            &amount,
        );
        Ok(amount)
    }

    /// Offers a loan under an unused `id` that the lender picks. Nothing is
    /// binding until the borrower accepts it.
    pub fn offer_loan(
        env: Env,
        id: u64,
        fleet_id: u64,
        borrower: Address,
        terms: Terms,
    ) -> Result<(), Error> {
        let fleet = load_fleet(&env, fleet_id)?;
        fleet.lender.require_auth();
        let ok = terms.principal > 0
            && terms.installment > 0
            && terms.count > 0
            && terms.count <= MAX_INSTALLMENTS
            && terms.period > 0
            && terms.period <= MAX_DURATION
            && terms.codes > 0;
        if !ok {
            return Err(Error::InvalidTerms);
        }
        if env.storage().persistent().has(&DataKey::Loan(id)) {
            return Err(Error::IdTaken);
        }
        let loan = Loan {
            fleet_id,
            borrower: borrower.clone(),
            tip: terms.tip.clone(),
            codes_left: terms.codes,
            terms,
            status: Status::Offered,
            start: 0,
            paid: 0,
            notice_at: None,
            locked_at: 0,
            cured_at: 0,
            units_credited: 0,
            reserve: 0,
            comp_total: 0,
            owed: 0,
            credit: 0,
        };
        save_loan(&env, id, &loan);
        pay_code_rent(&env);
        LoanOffered {
            loan_id: id,
            fleet_id,
            borrower,
        }
        .publish(&env);
        Ok(())
    }

    /// Records the formal notice that must come before a lock.
    pub fn post_notice(env: Env, loan_id: u64) -> Result<(), Error> {
        let mut loan = load_loan(&env, loan_id)?;
        load_fleet(&env, loan.fleet_id)?.lender.require_auth();
        if loan.status != Status::Active {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        if !is_overdue(&loan, now) {
            return Err(Error::NotOverdue);
        }
        if loan.notice_at.is_some() {
            return Err(Error::NoticeAlreadyPosted);
        }
        loan.notice_at = Some(now);
        save_loan(&env, loan_id, &loan);
        pay_code_rent(&env);
        NoticePosted { loan_id, at: now }.publish(&env);
        Ok(())
    }

    /// Locks the device, if the policy allows it and the bond can back it.
    pub fn lock(env: Env, loan_id: u64) -> Result<(), Error> {
        let mut loan = load_loan(&env, loan_id)?;
        let mut fleet = load_fleet(&env, loan.fleet_id)?;
        fleet.lender.require_auth();
        if loan.status != Status::Active {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        if !is_overdue(&loan, now) {
            return Err(Error::NotOverdue);
        }
        if now < next_due(&loan) + fleet.policy.lock_after {
            return Err(Error::LockTooEarly);
        }
        let notice_at = loan.notice_at.ok_or(Error::NoticeRequired)?;
        if now < notice_at + fleet.policy.notice_period {
            return Err(Error::NoticeTooRecent);
        }
        if loan.codes_left == 0 {
            return Err(Error::NoCodesLeft);
        }
        if fleet.owed > 0 {
            return Err(Error::BondInUse);
        }
        let reserve = fleet
            .policy
            .comp_per_unit
            .saturating_mul(fleet.policy.reserve_units as i128)
            .min(loan.terms.principal - loan.comp_total);
        // Past the cap a late unlock would cost the lender nothing.
        if reserve == 0 {
            return Err(Error::CapReached);
        }
        if reserve > fleet.bond - fleet.reserved {
            return Err(Error::InsufficientBond);
        }
        fleet.reserved += reserve;
        loan.reserve = reserve;
        loan.locked_at = now;
        loan.cured_at = 0;
        loan.units_credited = 0;
        loan.status = Status::Locked;
        save_fleet(&env, loan.fleet_id, &fleet);
        save_loan(&env, loan_id, &loan);
        update_record(&env, &fleet.lender, |r| r.locks += 1);
        pay_code_rent(&env);
        DeviceLocked { loan_id, at: now }.publish(&env);
        Ok(())
    }

    // -------------------------------------------------------------- borrower

    /// The borrower agrees to the terms and to the fleet's lock policy.
    /// The payment schedule starts now.
    pub fn accept_loan(env: Env, loan_id: u64) -> Result<(), Error> {
        let mut loan = load_loan(&env, loan_id)?;
        loan.borrower.require_auth();
        if loan.status != Status::Offered {
            return Err(Error::WrongStatus);
        }
        loan.start = env.ledger().timestamp();
        loan.status = Status::Active;
        save_loan(&env, loan_id, &loan);
        LoanAccepted {
            loan_id,
            start: loan.start,
        }
        .publish(&env);
        Ok(())
    }

    /// Pays `count` instalments in the fleet's token. Anyone may pay.
    pub fn pay(env: Env, payer: Address, loan_id: u64, count: u32) -> Result<(), Error> {
        payer.require_auth();
        let mut loan = load_loan(&env, loan_id)?;
        let mut fleet = load_fleet(&env, loan.fleet_id)?;
        apply_payment(&env, loan_id, &mut loan, &mut fleet, count)?;
        let amount = loan
            .terms
            .installment
            .checked_mul(count as i128)
            .ok_or(Error::InvalidAmount)?;
        fleet.collected += amount;
        save_fleet(&env, loan.fleet_id, &fleet);
        save_loan(&env, loan_id, &loan);
        TokenClient::new(&env, &fleet.token).transfer(
            &payer,
            env.current_contract_address(),
            &amount,
        );
        Ok(())
    }

    /// Records instalments paid outside Stellar, proven by a receipt that the
    /// fleet's payment company signed. Anyone may submit it.
    ///
    /// The clock starts when the receipt lands here, not at a time written in
    /// it, so holding a receipt back cannot earn compensation.
    pub fn pay_with_receipt(
        env: Env,
        loan_id: u64,
        count: u32,
        signature: BytesN<64>,
    ) -> Result<(), Error> {
        let mut loan = load_loan(&env, loan_id)?;
        let mut fleet = load_fleet(&env, loan.fleet_id)?;
        let signer = fleet.receipt_signer.clone().ok_or(Error::NoReceiptSigner)?;
        let message = Self::receipt_message(env.clone(), loan_id, loan.paid, count);
        env.crypto().ed25519_verify(&signer, &message, &signature);
        apply_payment(&env, loan_id, &mut loan, &mut fleet, count)?;
        save_fleet(&env, loan.fleet_id, &fleet);
        save_loan(&env, loan_id, &loan);
        Ok(())
    }

    /// Publishes the next unlock code. Only the real code is accepted. If the
    /// borrower had already paid, late time is compensated here.
    pub fn unlock(env: Env, loan_id: u64, code: BytesN<16>) -> Result<(), Error> {
        let mut loan = load_loan(&env, loan_id)?;
        if loan.status != Status::Locked && loan.status != Status::UnlockPending {
            return Err(Error::WrongStatus);
        }
        if hash_code(&env, &code) != loan.tip {
            return Err(Error::WrongCode);
        }
        let mut fleet = load_fleet(&env, loan.fleet_id)?;
        if loan.status == Status::UnlockPending {
            settle(&env, loan_id, &mut loan, &mut fleet);
            fleet.pending -= 1;
            let late = loan.units_credited > 0;
            update_record(&env, &fleet.lender, |r| {
                r.waiting -= 1;
                if late {
                    r.late += 1;
                } else {
                    r.on_time += 1;
                }
            });
        }
        fleet.reserved -= loan.reserve;
        loan.reserve = 0;
        loan.tip = code.clone();
        loan.codes_left -= 1;
        loan.status = if loan.paid == loan.terms.count {
            Status::Closed
        } else {
            Status::Active
        };
        save_fleet(&env, loan.fleet_id, &fleet);
        save_loan(&env, loan_id, &loan);
        DeviceUnlocked {
            loan_id,
            code,
            at: env.ledger().timestamp(),
        }
        .publish(&env);
        Ok(())
    }

    /// Pays the borrower whatever compensation is due now. Works while the
    /// device is still locked, so a lender gains nothing by staying silent.
    /// Anyone may call it; the money always goes to the borrower.
    pub fn claim(env: Env, loan_id: u64) -> Result<i128, Error> {
        let mut loan = load_loan(&env, loan_id)?;
        let mut fleet = load_fleet(&env, loan.fleet_id)?;
        let sent = settle(&env, loan_id, &mut loan, &mut fleet);
        if sent == 0 {
            return Err(Error::NothingToClaim);
        }
        save_fleet(&env, loan.fleet_id, &fleet);
        save_loan(&env, loan_id, &loan);
        Ok(sent)
    }

    // ----------------------------------------------------------------- views

    pub fn get_fleet(env: Env, fleet_id: u64) -> Result<Fleet, Error> {
        load_fleet(&env, fleet_id)
    }

    pub fn get_loan(env: Env, loan_id: u64) -> Result<Loan, Error> {
        load_loan(&env, loan_id)
    }

    /// How a lender has treated paid-up borrowers, over all of its fleets.
    pub fn get_record(env: Env, lender: Address) -> Record {
        load_record(&env, &lender)
    }

    /// What the device asks. It must stay open unless this returns true.
    pub fn is_locked(env: Env, loan_id: u64) -> Result<bool, Error> {
        let status = load_loan(&env, loan_id)?.status;
        Ok(status == Status::Locked || status == Status::UnlockPending)
    }

    /// How strict the lock may be now. A lock starts limited and becomes full
    /// only when the oldest unpaid instalment is `full_after` overdue. Paying
    /// eases it at once, even before the lender publishes the code.
    pub fn lock_level(env: Env, loan_id: u64) -> Result<LockLevel, Error> {
        let loan = load_loan(&env, loan_id)?;
        Ok(match loan.status {
            Status::Locked => {
                let full_after = load_fleet(&env, loan.fleet_id)?.policy.full_after;
                if env.ledger().timestamp() < next_due(&loan) + full_after {
                    LockLevel::Limited
                } else {
                    LockLevel::Full
                }
            }
            Status::UnlockPending => LockLevel::Limited,
            _ => LockLevel::Open,
        })
    }

    /// The exact bytes a payment company signs. `paid_before` makes each
    /// receipt usable once.
    pub fn receipt_message(env: Env, loan_id: u64, paid_before: u32, count: u32) -> Bytes {
        let mut m = Bytes::from_slice(&env, RECEIPT_DOMAIN);
        m.append(&env.ledger().network_id().into());
        m.append(&env.current_contract_address().to_xdr(&env));
        m.extend_from_array(&loan_id.to_be_bytes());
        m.extend_from_array(&paid_before.to_be_bytes());
        m.extend_from_array(&count.to_be_bytes());
        m
    }
}

// -------------------------------------------------------------------- helpers

/// Due time of the oldest unpaid instalment.
fn next_due(loan: &Loan) -> u64 {
    loan.start + loan.terms.period * (loan.paid as u64 + 1)
}

fn is_overdue(loan: &Loan, now: u64) -> bool {
    loan.paid < loan.terms.count && now > next_due(loan)
}

fn hash_code(env: &Env, code: &BytesN<16>) -> BytesN<16> {
    let full = env.crypto().sha256(&code.clone().into()).to_array();
    let mut half = [0u8; 16];
    half.copy_from_slice(&full[..16]);
    BytesN::from_array(env, &half)
}

fn apply_payment(
    env: &Env,
    loan_id: u64,
    loan: &mut Loan,
    fleet: &mut Fleet,
    count: u32,
) -> Result<(), Error> {
    if loan.status == Status::Offered || loan.status == Status::Closed {
        return Err(Error::WrongStatus);
    }
    if count == 0 || count > loan.terms.count - loan.paid {
        return Err(Error::InvalidAmount);
    }
    let now = env.ledger().timestamp();
    loan.paid += count;
    let cured = !is_overdue(loan, now);
    if cured {
        loan.notice_at = None;
        if loan.status == Status::Locked {
            loan.status = Status::UnlockPending;
            loan.cured_at = now;
            fleet.pending += 1;
            update_record(env, &fleet.lender, |r| r.waiting += 1);
        } else if loan.status == Status::Active && loan.paid == loan.terms.count {
            loan.status = Status::Closed;
        }
    }
    PaymentRecorded {
        loan_id,
        count,
        paid: loan.paid,
        cured,
        at: now,
    }
    .publish(env);
    Ok(())
}

/// Started late units past the unlock window.
fn late_units(loan: &Loan, fleet: &Fleet, now: u64) -> u64 {
    if loan.status != Status::UnlockPending {
        return 0;
    }
    now.saturating_sub(loan.cured_at + fleet.policy.unlock_window)
        .div_ceil(fleet.policy.late_unit)
}

/// Credits new late units and pays the borrower. Returns the amount sent.
///
/// Money comes from this loan's reserve, then from free bond. What the bond
/// cannot cover stays in `owed`. If the borrower's account cannot receive the
/// token, the money is set aside in `credit`, so a failed transfer can never
/// block an unlock or freeze the lender's bond.
fn settle(env: &Env, loan_id: u64, loan: &mut Loan, fleet: &mut Fleet) -> i128 {
    let units = late_units(loan, fleet, env.ledger().timestamp());
    let new_units = units.saturating_sub(loan.units_credited);
    let new = fleet
        .policy
        .comp_per_unit
        .saturating_mul(new_units as i128)
        .min(loan.terms.principal - loan.comp_total);
    loan.units_credited += new_units;
    loan.comp_total += new;
    loan.owed += new;
    fleet.owed += new;
    if new_units > 0 {
        update_record(env, &fleet.lender, |r| {
            r.late_units += new_units;
            r.compensation += new;
        });
    }

    let from_reserve = loan.owed.min(loan.reserve);
    let from_free = (loan.owed - from_reserve).min(fleet.bond - fleet.reserved);
    let funded = from_reserve + from_free;
    loan.reserve -= from_reserve;
    fleet.reserved -= from_reserve;
    fleet.bond -= funded;
    loan.owed -= funded;
    fleet.owed -= funded;
    loan.credit += funded;

    let amount = loan.credit;
    if amount == 0 {
        return 0;
    }
    let sent = TokenClient::new(env, &fleet.token).try_transfer(
        &env.current_contract_address(),
        &loan.borrower,
        &amount,
    );
    if !matches!(sent, Ok(Ok(()))) {
        return 0;
    }
    loan.credit = 0;
    CompensationPaid {
        loan_id,
        borrower: loan.borrower.clone(),
        amount,
    }
    .publish(env);
    amount
}

fn load_fleet(env: &Env, id: u64) -> Result<Fleet, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Fleet(id))
        .ok_or(Error::NotFound)
}

fn save_fleet(env: &Env, id: u64, fleet: &Fleet) {
    save(env, &DataKey::Fleet(id), fleet);
}

fn load_loan(env: &Env, id: u64) -> Result<Loan, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Loan(id))
        .ok_or(Error::NotFound)
}

fn load_record(env: &Env, lender: &Address) -> Record {
    env.storage()
        .persistent()
        .get(&DataKey::Record(lender.clone()))
        .unwrap_or_default()
}

fn update_record(env: &Env, lender: &Address, change: impl FnOnce(&mut Record)) {
    let mut record = load_record(env, lender);
    change(&mut record);
    save(env, &DataKey::Record(lender.clone()), &record);
}

fn save_loan(env: &Env, id: u64, loan: &Loan) {
    save(env, &DataKey::Loan(id), loan);
}

fn save<V>(env: &Env, key: &DataKey, value: &V)
where
    V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
{
    let store = env.storage().persistent();
    store.set(key, value);
    store.extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}

/// Pays the rent that keeps the contract's own code live.
///
/// The code is by far the largest entry, so its rent is the largest fee here.
/// Only calls that a lender signs pay it, never a borrower's payment or claim.
/// Topping up once a day keeps each bill small.
fn pay_code_rent(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_EXTEND - DAY_LEDGERS, TTL_EXTEND);
}
