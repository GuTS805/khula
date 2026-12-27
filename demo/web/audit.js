// Works out from a loan's events whether its lender kept the rules. It repeats
// the contract's sums on its own, so that a reader has to trust neither side.
import { STATUS, dollars } from "./rules.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 45 becomes "45 seconds" and 90000 becomes "1 day 1 hour". */
export function span(seconds) {
  const parts = [];
  for (const [size, name] of [[DAY, "day"], [HOUR, "hour"], [MINUTE, "minute"], [1, "second"]]) {
    const count = Math.floor(seconds / size);
    seconds -= count * size;
    if (count) parts.push(`${count} ${name}${count === 1 ? "" : "s"}`);
  }
  return parts.slice(0, 2).join(" ") || "0 seconds";
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const hashCode = async (code) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(code))).subarray(0, 16));

/**
 * `events` are this loan's, oldest first: `{ name, data, at, tx }`. Returns the
 * history as `rows` and the verdicts as `checks`, or null if the start is missing.
 */
export async function audit({ loan, policy, events, now }) {
  if (events[0]?.name !== "loan_offered") return null;
  const wait = Number(policy.lock_after);
  const noticePeriod = Number(policy.notice_period);
  const window = Number(policy.unlock_window);
  const { terms } = loan;
  const rows = [];
  const checks = [];
  const check = (ok, text) => checks.push({ ok, text });

  let start = 0;
  let paid = 0;
  let tip = hex(terms.tip);
  let noticeAt = null;
  let locked = false;
  let curedAt = null;
  let earned = 0n;
  let received = 0n;

  /** Adds what the lender owes for one wait, up to the amount lent. */
  const addWait = (seconds) => {
    const units = BigInt(Math.max(0, Math.ceil((seconds - window) / Number(policy.late_unit))));
    const total = earned + units * policy.comp_per_unit;
    earned = total < terms.principal ? total : terms.principal;
  };

  for (const { name, data, at, tx } of events) {
    const row = { at, tx, name, data };
    rows.push(row);
    if (name === "loan_accepted") {
      start = at;
    } else if (name === "notice_posted") {
      noticeAt = at;
    } else if (name === "device_locked") {
      const overdue = at - start - Number(terms.period) * (paid + 1);
      check(overdue >= wait, `Locked ${span(Math.max(0, overdue))} after the missed payment. The rule: not before ${span(wait)}.`);
      const warned = noticeAt === null ? null : at - noticeAt;
      check(
        warned !== null && warned >= noticePeriod,
        warned === null ? "Locked without a warning." : `Warned ${span(warned)} before the lock. The rule: at least ${span(noticePeriod)}.`,
      );
      locked = true;
      curedAt = null;
    } else if (name === "payment_recorded") {
      paid = data.paid;
      if (data.cured) {
        noticeAt = null;
        if (locked) curedAt ??= at;
      }
    } else if (name === "compensation_paid") {
      received += data.amount;
    } else if (name === "device_unlocked") {
      check((await hashCode(data.code)) === tip, "The published code is the real one: its hash matches the one fixed before.");
      tip = hex(data.code);
      if (curedAt !== null) {
        addWait(at - curedAt);
        check(at - curedAt <= window, `Opened ${span(at - curedAt)} after payment. The rule: within ${span(window)}.`);
      }
      locked = false;
      curedAt = null;
    }
  }

  if (curedAt !== null) {
    addWait(now - curedAt);
    check(now - curedAt <= window, `Paid ${span(now - curedAt)} ago and still locked. The rule: open within ${span(window)}.`);
  }
  if (earned > 0n || received > 0n) {
    check(received === earned, `The wait earned ${dollars(earned)}, and the bond has paid ${dollars(received)}.`);
  }
  if (loan.status === STATUS.Closed) check(!locked, "Fully paid, so it can never be locked again.");
  return { rows, checks };
}

/** Compares a lender's rules with the limits in the Reserve Bank's paragraphs 100S and 100T. */
export function rbiLimits(policy) {
  return [
    [policy.lock_after >= 30 * DAY, "First restriction", policy.lock_after, "not before 30 days"],
    [policy.full_after >= 60 * DAY, "Full restriction", policy.full_after, "not before 60 days"],
    [policy.unlock_window <= HOUR, "Opening after payment", policy.unlock_window, "within 1 hour"],
  ].map(([ok, name, value, limit]) => ({ ok, name, value: span(Number(value)), limit }));
}
