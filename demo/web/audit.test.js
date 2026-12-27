import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { audit, rbiLimits, span } from "./audit.js";
import { DOLLAR, POLICY, STATUS, TERMS } from "./rules.js";

const DAY = 86_400n;
const REAL = { ...POLICY, lock_after: 30n * DAY, full_after: 60n * DAY, unlock_window: 3600n, late_unit: 3600n };
const START = 1000;
const code = Buffer.alloc(16, 7);
const tip = createHash("sha256").update(code).digest().subarray(0, 16);
const loan = { status: STATUS.Closed, terms: { ...TERMS, tip } };
const event = (name, at, data = {}) => ({ name, at: START + at, data, tx: "" });

/** Due after 15 s, warned at 20 s, then locked, paid at 40 s and opened. */
const story = ({ lock = 30, open = 50, paid = 0n, with: key = code } = {}) => [
  event("loan_offered", -5),
  event("loan_accepted", 0),
  event("notice_posted", 20),
  event("device_locked", lock),
  event("payment_recorded", 40, { paid: 1, cured: true }),
  ...(paid ? [event("compensation_paid", open, { amount: paid })] : []),
  event("device_unlocked", open, { code: key }),
];
const run = (events, changes = {}) => audit({ loan, policy: POLICY, events, now: START + 500, ...changes });
const verdicts = async (...args) => (await run(...args)).checks.map(({ ok }) => ok);

test("a lender who kept every rule passes every check", async () => {
  const { rows, checks } = await run(story());
  assert.equal(rows.length, 6);
  assert.deepEqual(checks.map(({ ok }) => ok), [true, true, true, true, true]);
  assert.match(checks[0].text, /Locked 15 seconds after/);
});

test("the exact limits still count as kept, one second more does not", async () => {
  assert.equal((await verdicts(story({ open: 60 })))[3], true);
  assert.equal((await verdicts(story({ open: 61, paid: 3n * DOLLAR })))[3], false);
  assert.equal((await verdicts(story({ lock: 29 })))[0], false);
  assert.equal((await verdicts(story({ lock: 23 })))[1], false);
});

test("a late lender fails on time and passes on money only if the sum is right", async () => {
  const late = (paid) => verdicts(story({ open: 81, paid })); // two started units
  assert.deepEqual(await late(6n * DOLLAR), [true, true, true, false, true, true]);
  assert.equal((await late(3n * DOLLAR))[4], false);
  assert.equal((await late(0n))[4], false);
});

test("compensation stops at the amount lent", async () => {
  assert.equal((await verdicts(story({ open: 4000, paid: TERMS.principal })))[4], true);
});

test("a fake code and a lock without a warning are caught", async () => {
  assert.equal((await verdicts(story({ with: Buffer.alloc(16, 8) })))[2], false);
  const events = story().filter(({ name }) => name !== "notice_posted");
  assert.equal((await verdicts(events))[1], false);
});

test("a device that is still locked after payment is judged by the time now", async () => {
  const open = { loan: { ...loan, status: STATUS.UnlockPending } };
  const events = story().slice(0, -1);
  assert.deepEqual(await verdicts(events, { ...open, now: START + 60 }), [true, true, true]);
  assert.deepEqual(await verdicts(events, { ...open, now: START + 61 }), [true, true, false, false]);
});

test("without the beginning there is no verdict", async () => {
  assert.equal(await run(story().slice(1)), null);
  assert.equal(await run([]), null);
});

test("rules are compared with the Reserve Bank's limits", () => {
  assert.deepEqual(rbiLimits(REAL).map(({ ok }) => ok), [true, true, true]);
  assert.deepEqual(rbiLimits(POLICY).map(({ ok }) => ok), [false, false, true]);
  assert.equal(span(90_000), "1 day 1 hour");
});
