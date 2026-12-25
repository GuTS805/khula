// What the page needs to know about the contract's rules. The contract alone
// decides; this only explains its state between two reads.

export const STATUS = { Offered: 0, Active: 1, Locked: 2, UnlockPending: 3, Closed: 4 };

const REFUSALS = {
  5: "that is not possible in this state.",
  6: "nothing is overdue yet.",
  7: "it is too early to lock.",
  8: "a notice must be sent first.",
  9: "the notice is too recent.",
  10: "a notice was already sent.",
  11: "no unlock codes are left.",
  12: "this is not the real unlock code.",
  13: "the bond is too small to back this lock.",
  14: "the bond is needed for a borrower.",
  15: "nothing to claim yet.",
};
export const refusal = (code) => REFUSALS[code] ?? `contract error ${code}.`;

/** When the oldest unpaid instalment falls due, in seconds. */
export const dueAt = (loan) => Number(loan.start + loan.terms.period * BigInt(loan.paid + 1));

/** The running clock of a paid-up device that is still locked. */
export function compensation(loan, policy, now) {
  const deadline = Number(loan.cured_at + policy.unlock_window);
  const secondsLeft = Math.min(deadline - now, Number(policy.unlock_window));
  if (secondsLeft >= 0) return { secondsLeft, units: 0, earned: 0n };
  const units = Math.ceil(-secondsLeft / Number(policy.late_unit));
  const earned = BigInt(units) * policy.comp_per_unit;
  return { secondsLeft, units, earned: earned < loan.terms.principal ? earned : loan.terms.principal };
}
