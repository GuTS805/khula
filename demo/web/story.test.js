import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { CHECKS, DOLLAR, LEDGER_LAG, POLICY, STATUS, TERMS } from "./rules.js";
import { scene } from "./story.js";

const START = 1000;
/** `n` seconds after the start, as the last closed ledger sees it. */
const ledger = (n) => START + n + LEDGER_LAG;
const loan = (changes) => ({
  status: STATUS.Active, start: BigInt(START), paid: 0, notice_at: null, cured_at: 0n,
  comp_total: 0n, owed: 0n, credit: 0n, terms: TERMS, ...changes,
});
const at = (now, loanChanges, view = {}) =>
  scene({ thing: "phone", page: 2, triedLock: true, stalling: false, offline: false, deviceLocked: false, loan: loan(loanChanges), ...view }, now);
const ids = (s) => s.actions.map(([id]) => id);

test("the introduction ends with Asha's agreement", () => {
  const page = (n) => scene({ thing: "scooter", page: n, loan: null }, 0);
  assert.deepEqual([0, 1, 2].map((n) => ids(page(n))[0]), ["next", "next", "agree"]);
  assert.match(page(0).title, /scooter/);
  assert.equal(scene({ thing: "phone", page: 2, loan: loan({ status: STATUS.Offered }) }, 0).key, "deal");
});

test("the way to a lock follows the contract's dates", () => {
  assert.equal(at(ledger(1), {}, { triedLock: false }).key, "early");
  assert.equal(at(ledger(15)).key, "month"); // due, but not yet overdue
  assert.equal(at(ledger(16)).key, "missed");
  const notice_at = BigInt(START + 16);
  assert.equal(at(ledger(29), { notice_at }).key, "patience");
  assert.deepEqual(ids(at(ledger(30), { notice_at })), ["lock"]);
  // A late notice moves the date.
  assert.equal(at(ledger(43), { notice_at: BigInt(START + 40) }).key, "patience");
  assert.equal(at(ledger(44), { notice_at: BigInt(START + 40) }).key, "allowed");
});

test("a wait of 30 days counts down from 30 to 1", () => {
  assert.match(at(START).timer.text, /30 days$/);
  assert.match(at(ledger(15)).timer.text, /1 day$/);
  // The notice may come long after the missed payment.
  assert.match(at(ledger(16), { notice_at: BigInt(START + 16) }).timer.text, /28 days$/);
});

test("the early try never claims that a missed payment was not missed", () => {
  assert.match(at(ledger(5), {}, { triedLock: false }).text, /nothing wrong/);
  assert.match(at(ledger(20), {}, { triedLock: false }).text, /late/);
});

test("a phone's lock is limited until the contract allows a full one", () => {
  const locked = { status: STATUS.Locked, notice_at: BigInt(START + 16) };
  const early = at(ledger(31), locked, { deviceLocked: true });
  assert.match(early.text, /calls, SMS and emergency help still work/);
  assert.match(early.timer.text, /29 days$/);
  assert.equal(early.stale, false);
  assert.equal(at(ledger(60), locked, { deviceLocked: true }).stale, true, "asks the contract again");
  const full = at(ledger(61), locked, { deviceLocked: true, deviceFull: true });
  assert.match(full.text, /cannot call out/);
  assert.equal(full.stale, undefined);
  assert.equal(at(ledger(31), locked, { thing: "scooter" }).timer, undefined);
});

const paid = { status: STATUS.UnlockPending, paid: 1, cured_at: 2000n };

test("after a payment the hour runs, then the jar owes money", () => {
  assert.match(at(2000, paid).timer.text, /^1 h 0 min left$/);
  assert.match(at(2010, paid).timer.text, /^30 min left$/);
  assert.deepEqual(ids(at(2010, paid, { stalling: true })), ["open"]);
  assert.match(at(2021, paid).title, /\$3/);
  assert.match(at(2041, paid).title, /\$6/);
});

test("a claim is offered only when the contract would pay", () => {
  assert.ok(!ids(at(2021, paid)).includes("claim"));
  assert.ok(ids(at(2027, paid)).includes("claim"));
  assert.ok(!ids(at(2030, { ...paid, comp_total: POLICY.comp_per_unit })).includes("claim"));
});

const closed = { status: STATUS.Closed, paid: 1, cured_at: 2000n };

test("a device without internet needs the code typed in", () => {
  const s = at(2100, closed, { deviceLocked: true, offline: true });
  assert.deepEqual(ids(s), ["code", "wrong"]);
  assert.equal(s.screen.look, "locked");
});

test("the ending tells what the contract paid, not what was planned", () => {
  assert.equal(at(2100, closed).title, "Open on time.");
  assert.match(at(2100, { ...closed, comp_total: 6n * DOLLAR }).title, /\$6/);
  // Money still owed has not been received.
  assert.equal(at(2100, { ...closed, comp_total: 3n * DOLLAR, owed: 3n * DOLLAR }).title, "Open on time.");
});

test("the proof explains every call the page makes", () => {
  const source = readFileSync(new URL("./session.js", import.meta.url), "utf8");
  const methods = Object.keys(CHECKS).filter((name) => source.includes(`"${name}"`));
  assert.deepEqual(methods, Object.keys(CHECKS));
});
