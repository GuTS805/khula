// The rules of the demo's deal, and what they mean at a given moment.
// The contract alone decides; this only explains its state between two reads.

/** One test dollar, in the token's smallest unit. */
export const DOLLAR = 10_000_000n;

export const STATUS = { Offered: 0, Active: 1, Locked: 2, UnlockPending: 3, Closed: 4 };

export const LOCK_LEVEL = { Open: 0, Limited: 1, Full: 2 };

// The demo's fast clock: before a lock 15 seconds stand for 30 days, between the
// limited and the full lock 30 seconds do, so that both can be seen. After a
// payment 20 seconds stand for 1 hour.
export const MINUTES_PER_SECOND = 3;

export const POLICY = {
  lock_after: 15n,
  full_after: 45n,
  notice_period: 4n,
  unlock_window: 20n,
  late_unit: 20n,
  comp_per_unit: 3n * DOLLAR,
  reserve_units: 24,
};
export const TERMS = { principal: 40n * DOLLAR, installment: 40n * DOLLAR, count: 1, period: 15n, codes: 1 };
export const BOND = 100n * DOLLAR;

/** The contract checks a call against the last closed ledger, about this many seconds old. */
export const LEDGER_LAG = 6;

/** What the contract makes sure of in each call, for readers of the proof. */
export const CHECKS = {
  create_fleet: "Stores the lock rules. No function can change them later.",
  deposit_bond: "Moves the lender's money into the contract through the Stellar Asset Contract.",
  offer_loan: "Only the lender can offer. Stores the hash of the secret unlock code.",
  accept_loan: "Only the buyer can accept. Nothing binds her before this.",
  post_notice: "Needs a missed payment. Stores the ledger's time.",
  lock: "Needs 30 days, a warning and enough free money in the jar, which it sets aside. Limited until 60 days.",
  pay: "Takes the payment, then starts the lender's clock with the ledger's time.",
  pay_with_receipt: "Checks the payment company's ed25519 signature. Each receipt works once.",
  unlock: "Hashes the code with SHA-256 and compares it. Pays the buyer if it came late.",
  claim: "Pays the buyer from the jar, even if the lender stays silent.",
};

const REFUSALS = {
  5: "That is not possible right now.",
  6: "No payment has been missed.",
  7: "It is too early. The full 30 days have not passed.",
  8: "The buyer has to be warned first.",
  9: "The warning is too recent.",
  10: "A warning was already sent.",
  11: "There are no unlock codes left.",
  12: "That is not the real code, so the clock keeps running.",
  13: "There is not enough money in the jar.",
  14: "The money in the jar is promised to a buyer.",
  15: "There is nothing to pay out yet. Try again in a few seconds.",
};
export const refusal = (code) => REFUSALS[code] ?? `Contract error ${code}.`;

/** When the oldest unpaid instalment falls due, in seconds. */
export const dueAt = (loan) => Number(loan.start + loan.terms.period * BigInt(loan.paid + 1));

/** When the contract will first allow a lock, once a notice is out. */
export const lockableAt = (loan, policy) =>
  Math.max(dueAt(loan) + Number(policy.lock_after), Number(loan.notice_at + policy.notice_period));

/** When a limited lock may become a full one. */
export const fullAt = (loan, policy) => dueAt(loan) + Number(policy.full_after);

/** The running clock of a paid-up device that is still locked. */
export function compensation(loan, policy, now) {
  const deadline = Number(loan.cured_at + policy.unlock_window);
  const secondsLeft = Math.min(deadline - now, Number(policy.unlock_window));
  if (secondsLeft >= 0) return { secondsLeft, units: 0, earned: 0n };
  const units = Math.ceil(-secondsLeft / Number(policy.late_unit));
  const earned = BigInt(units) * policy.comp_per_unit;
  return { secondsLeft, units, earned: earned < loan.terms.principal ? earned : loan.terms.principal };
}

export const dollars = (amount) =>
  `$${(Number(amount) / Number(DOLLAR)).toLocaleString("en", { maximumFractionDigits: 2 })}`;
