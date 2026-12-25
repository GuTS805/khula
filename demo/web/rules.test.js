import assert from "node:assert/strict";
import { test } from "node:test";
import { compensation, dueAt } from "./rules.js";

const policy = { unlock_window: 20n, late_unit: 10n, comp_per_unit: 3n };
const loan = { start: 1000n, paid: 1, cured_at: 5000n, terms: { period: 30n, principal: 10n } };

test("the next due date follows the instalments paid", () => {
  assert.equal(dueAt(loan), 1060);
});

test("compensation starts only after the window and stops at the principal", () => {
  assert.deepEqual(compensation(loan, policy, 5020), { secondsLeft: 0, units: 0, earned: 0n });
  assert.equal(compensation(loan, policy, 5021).earned, 3n);
  assert.equal(compensation(loan, policy, 5030).units, 1);
  assert.equal(compensation(loan, policy, 5031).units, 2);
  assert.equal(compensation(loan, policy, 9999).earned, 10n);
});
