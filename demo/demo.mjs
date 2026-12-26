// Runs Khula's four cases on Stellar testnet with real transactions.
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
  assertTestnet,
  call,
  callRefused,
  clientFor,
  contractLink,
  createTestMoney,
  loadContract,
  read,
  txLink,
  waitForChainTime,
} from "./stellar.mjs";

const TUSD = 10_000_000n; // one test dollar, 7 decimals
const DAY = 86_400n;
const PERIOD = 10n; // seconds between instalments, so the demo is quick
const LOCK_TOO_EARLY = 7;
const WRONG_CODE = 12;

const HOUR = 3_600n;
const LIMITED = 1;
const COMP_PER_HOUR = 3n * TUSD;
const REAL_RULES = { lock_after: 30n * DAY, full_after: 60n * DAY, notice_period: 7n * DAY, unlock_window: HOUR, late_unit: HOUR };
const FAST_LOCK = { ...REAL_RULES, lock_after: 0n, notice_period: 0n };
const FAST_LOCK_AND_CLOCK = { ...FAST_LOCK, unlock_window: 5n };

function check(condition, message) {
  if (!condition) throw new Error(`Check failed: ${message}`);
}

const randomId = () => randomBytes(8).readBigUInt64BE();
const nextCode = (code) => createHash("sha256").update(code).digest().subarray(0, 16);

/** A lender, a borrower and an accepted loan whose first instalment is overdue. */
async function overdueLoan(base, money, lenderKey, borrowerKey, rules) {
  const steps = [];
  const as = (keypair) => {
    const client = clientFor(base, keypair);
    return async (label, method, args) => {
      const { hash } = await call(client, method, args);
      steps.push({ label, tx: hash });
    };
  };
  const lender = as(lenderKey);
  const borrower = as(borrowerKey);

  const fleetId = randomId();
  await lender("Lender opens a fleet", "create_fleet", {
    id: fleetId,
    lender: lenderKey.publicKey(),
    token: money.token,
    policy: { ...rules, comp_per_unit: COMP_PER_HOUR, reserve_units: 24 },
    receipt_signer: undefined,
  });
  await lender("Lender deposits the bond", "deposit_bond", {
    from: lenderKey.publicKey(),
    fleet_id: fleetId,
    amount: 100n * TUSD,
  });
  const code = randomBytes(16);
  const loanId = randomId();
  await lender("Lender offers a loan", "offer_loan", {
    id: loanId,
    fleet_id: fleetId,
    borrower: borrowerKey.publicKey(),
    terms: {
      principal: 100n * TUSD,
      installment: 40n * TUSD,
      count: 3,
      period: PERIOD,
      tip: nextCode(code),
      codes: 1,
    },
  });
  await borrower("Borrower accepts", "accept_loan", { loan_id: loanId });
  const loan = () => read(clientFor(base, borrowerKey), "get_loan", { loan_id: loanId });
  await waitForChainTime(Number((await loan()).start + PERIOD));
  await lender("Lender posts a notice", "post_notice", { loan_id: loanId });

  const tokenClient = await loadContract(money.token);
  return {
    steps,
    lender,
    borrower,
    loan,
    code,
    ids: { fleetId, loanId },
    lockLevel: () => read(clientFor(base, borrowerKey), "lock_level", { loan_id: loanId }),
    isLocked: () => read(clientFor(base, borrowerKey), "is_locked", { loan_id: loanId }),
    record: () => read(clientFor(base, borrowerKey), "get_record", { lender: lenderKey.publicKey() }),
    balance: () => read(tokenClient, "balance", { id: borrowerKey.publicKey() }),
    lockThenPay: async () => {
      await lender("Lender locks the phone", "lock", { loan_id: loanId });
      await borrower("Borrower pays all that is left", "pay", {
        payer: borrowerKey.publicKey(),
        loan_id: loanId,
        count: 3,
      });
    },
    refused: async (label, method, args, errorCode) => {
      const { hash } = await callRefused(base, lenderKey, method, args, errorCode, { fleetId, loanId });
      steps.push({ label, tx: hash, refused: true });
    },
  };
}

const cases = [
  {
    title: "Unlock in time: no compensation",
    rules: FAST_LOCK,
    async run(s) {
      await s.lockThenPay();
      check(await s.isLocked(), "the phone is locked until the code is out");
      check((await s.lockLevel()) === LIMITED, "a paid-up phone is never fully locked");
      const before = await s.balance();
      await s.lender("Lender publishes the real code", "unlock", { loan_id: s.ids.loanId, code: s.code });
      check(!(await s.isLocked()), "the phone is open");
      check((await s.balance()) === before, "the borrower got no compensation");
      return "Phone open, 0 TUSD compensation";
    },
  },
  {
    title: "Late unlock: the borrower is compensated",
    rules: FAST_LOCK_AND_CLOCK,
    async run(s) {
      await s.lockThenPay();
      const before = await s.balance();
      const { cured_at } = await s.loan();
      await waitForChainTime(Number(cured_at + s.rules.unlock_window));
      await s.lender("Lender publishes the code too late", "unlock", { loan_id: s.ids.loanId, code: s.code });
      check(!(await s.isLocked()), "the phone is open");
      const paid = (await s.balance()) - before;
      check(paid === COMP_PER_HOUR, `one started hour was paid, got ${paid}`);
      const record = await s.record();
      check(record.late === 1 && record.on_time === 0, "the lender's public record shows it");
      return `Phone open, ${paid / TUSD} TUSD paid from the lender's bond`;
    },
  },
  {
    title: "Lock before 30 days: refused",
    rules: REAL_RULES,
    async run(s) {
      const args = { loan_id: s.ids.loanId };
      await s.refused("Lender tries to lock", "lock", args, LOCK_TOO_EARLY);
      check(!(await s.isLocked()), "the phone stayed open");
      return "Refused with LockTooEarly, phone stayed open";
    },
  },
  {
    title: "Fake unlock code: refused",
    rules: FAST_LOCK,
    async run(s) {
      await s.lockThenPay();
      const fake = { loan_id: s.ids.loanId, code: randomBytes(16) };
      await s.refused("Lender publishes a fake code", "unlock", fake, WRONG_CODE);
      check(await s.isLocked(), "the fake code did not stop the clock");
      await s.lender("Lender publishes the real code", "unlock", { loan_id: s.ids.loanId, code: s.code });
      check(!(await s.isLocked()), "the phone is open");
      return "Fake code refused with WrongCode, real code accepted";
    },
  },
];

await assertTestnet();
const { contractId } = JSON.parse(await readFile(new URL("../testnet.json", import.meta.url), "utf8"));
console.log(`Khula on Stellar testnet\n${contractLink(contractId)}\n`);
console.log("Creating test accounts and test dollars (TUSD, no real value)...");
const base = await loadContract(contractId);
const money = await createTestMoney(cases.length * 2, "1000");
console.log("Running the four cases side by side. This takes one to two minutes...\n");

const outcomes = await Promise.allSettled(
  cases.map(async ({ rules, run }, i) => {
    const s = await overdueLoan(base, money, money.holders[2 * i], money.holders[2 * i + 1], rules);
    s.rules = rules;
    return { result: await run(s), lender: money.holders[2 * i].publicKey(), steps: s.steps };
  }),
);

const report = [];
outcomes.forEach((outcome, i) => {
  const ok = outcome.status === "fulfilled";
  console.log(`${ok ? "PASS" : "FAIL"}  Case ${i + 1}. ${cases[i].title}`);
  if (!ok) {
    console.log(`      ${outcome.reason?.stack ?? outcome.reason}\n`);
    return;
  }
  const { result, lender, steps } = outcome.value;
  console.log(`      ${result}`);
  for (const { label, tx, refused } of steps) {
    console.log(`      ${label}${refused ? " (refused)" : ""}\n        ${txLink(tx)}`);
  }
  console.log();
  report.push({ case: cases[i].title, result, lender, steps });
});

if (report.length !== cases.length) {
  process.exitCode = 1;
} else if (process.argv[2] === "--save" && process.argv[3]) {
  await writeFile(process.argv[3], `${JSON.stringify({ contractId, cases: report }, null, 2)}\n`);
}
