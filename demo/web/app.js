import { Keypair } from "@stellar/stellar-sdk";
import { Device, makeCodes } from "../../kit/index.js";
import deployment from "../../testnet.json";
import savedRun from "../../testnet-run.json";
import {
  Refused,
  assertTestnet,
  call,
  clientFor,
  contractLink,
  createTestMoney,
  loadContract,
  read,
  server,
  txLink,
} from "../stellar.mjs";
import { STATUS, compensation, dueAt, refusal } from "./rules.js";

const TUSD = 10_000_000n;
const POLICY = {
  lock_after: 30n,
  notice_period: 7n,
  unlock_window: 20n,
  late_unit: 10n,
  comp_per_unit: 3n * TUSD,
  reserve_units: 24,
};
const TERMS = { principal: 100n * TUSD, installment: 40n * TUSD, count: 3, period: 30n, codes: 1 };
const BOND = 200n * TUSD;
const POLL_MS = 3000;
/** The contract checks a call against the last closed ledger, about this old. */
const LEDGER_LAG = 6;

const $ = (id) => document.getElementById(id);
const money = (amount) => (Number(amount) / Number(TUSD)).toLocaleString("en", { maximumFractionDigits: 2 });
const randomId = () => crypto.getRandomValues(new BigUint64Array(1))[0];

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ------------------------------------------------------------------- session

const state = { base: null, lender: null, upi: null, token: null, fleetId: null, fleet: null, items: [] };

let clockOffset = -Infinity;
/** Testnet's own time in seconds, moved forward by the local clock. */
const chainNow = () => Date.now() / 1000 + clockOffset;

async function syncClock() {
  const { closeTime } = await server.getLatestLedger();
  clockOffset = Math.max(clockOffset, Number(closeTime) - Date.now() / 1000);
}

/** One account's transactions must go out one after another. */
function inOrder(keypair) {
  const client = clientFor(state.base, keypair);
  let last = Promise.resolve();
  return {
    keypair,
    client,
    send(method, args) {
      const next = last.then(() => call(client, method, args));
      last = next.catch(() => {});
      return next;
    },
  };
}

function log(text, { tx, bad } = {}) {
  $("log").querySelector(".empty")?.remove();
  const link = tx
    ? el("a", { href: txLink(tx), target: "_blank", rel: "noreferrer", textContent: "transaction" })
    : el("span", { textContent: bad ? "not sent" : "" });
  $("log").prepend(el("li", {}, el("span", { textContent: text, className: bad ? "bad" : "" }), link));
}

/** Runs a step, logs it, and returns true if it went through. */
async function step(label, who, method, args, say) {
  try {
    const { hash } = await who.send(method, args);
    log(label, { tx: hash });
    say?.(label, "good");
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) console.error(error);
    const why = error instanceof Refused ? `Refused: ${refusal(error.code)}` : "Testnet did not complete this. Try again.";
    log(`${label}. ${why}`, { bad: true });
    say?.(why, "bad");
    return false;
  }
}

async function must(label, who, method, args) {
  const { hash } = await who.send(method, args);
  log(label, { tx: hash });
}

// --------------------------------------------------------------------- setup

const progress = (text) => ($("progress").textContent = text);

async function connect() {
  if (state.base) return;
  await assertTestnet();
  state.base = await loadContract(deployment.contractId);
}

async function openAccounts() {
  progress("Creating test accounts and test dollars...");
  await connect();
  const { holders, token } = await createTestMoney(3, "10000");
  const [lender, phone, scooter] = holders.map(inOrder);
  Object.assign(state, { token, upi: Keypair.random(), owners: [phone, scooter] });
  const fleetId = randomId();
  progress("The lender opens a fleet...");
  await must("Lender opened a fleet with fixed rules", lender, "create_fleet", {
    id: fleetId,
    lender: lender.keypair.publicKey(),
    token,
    policy: POLICY,
    receipt_signer: state.upi.rawPublicKey(),
  });
  Object.assign(state, { lender, fleetId });
}

async function newRound() {
  progress("The lender deposits the bond...");
  const fleet = await read(state.lender.client, "get_fleet", { fleet_id: state.fleetId });
  const missing = BOND - (fleet.bond - fleet.reserved);
  if (missing > 0n) {
    await must(`Lender put ${money(missing)} TUSD into the bond`, state.lender, "deposit_bond", {
      from: state.lender.keypair.publicKey(),
      fleet_id: state.fleetId,
      amount: missing,
    });
  }
  progress("The lender offers two loans...");
  const items = [];
  for (const [i, name] of ["Phone", "Scooter"].entries()) {
    const { tip, codes } = await makeCodes(TERMS.codes);
    const item = { name, owner: state.owners[i], loanId: randomId(), codes, device: new Device(tip) };
    await must(`Lender offered a loan for the ${name.toLowerCase()}`, state.lender, "offer_loan", {
      id: item.loanId,
      fleet_id: state.fleetId,
      borrower: item.owner.keypair.publicKey(),
      terms: { ...TERMS, tip: hexToBytes(tip) },
    });
    items.push(item);
  }
  progress("The borrowers accept...");
  await Promise.all(
    items.map((item) =>
      must(`${item.name} buyer accepted the loan`, item.owner, "accept_loan", { loan_id: item.loanId }),
    ),
  );
  state.items = items;
  build();
  await poll();
}

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
const bytesToHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

$("start").addEventListener("click", async () => {
  $("start").disabled = true;
  try {
    if (!state.lender) await openAccounts();
    await newRound();
    $("stage").hidden = $("clock").hidden = false;
    $("start").textContent = "Start a new round";
    progress("Ready. The first instalment falls due 30 seconds after the loans were accepted.");
    $("address").value = state.lender.keypair.publicKey();
    await showCard();
  } catch (error) {
    console.error(error);
    progress("Testnet did not answer. Please try again.");
  } finally {
    $("start").disabled = false;
  }
});

// ------------------------------------------------------------------- actions

/** Wires buttons so that a panel does one thing at a time. */
function wire(root, actions) {
  for (const button of root.querySelectorAll("button[data-do]")) {
    button.addEventListener("click", async () => {
      const all = root.querySelectorAll(".buttons button");
      for (const b of all) b.disabled = true;
      try {
        await actions[button.dataset.do]();
        await poll();
      } finally {
        for (const b of all) b.disabled = false;
      }
    });
  }
}

function build() {
  const controls = [];
  const devices = [];
  for (const item of state.items) {
    const { name, loanId, owner } = item;
    const loan_id = loanId;
    const thing = name.toLowerCase();

    const control = $("control-template").content.cloneNode(true).firstElementChild;
    control.querySelector("h3").textContent = name;
    const publish = (label, code) =>
      step(label, state.lender, "unlock", { loan_id, code: hexToBytes(code) });
    wire(control, {
      notice: () => step(`Lender sent a notice for the ${thing}`, state.lender, "post_notice", { loan_id }),
      lock: () => step(`Lender locked the ${thing}`, state.lender, "lock", { loan_id }),
      unlock: async () => {
        // The code also goes to the borrower directly, for a device without internet.
        const { status } = item.loan;
        if (status === STATUS.Locked || status === STATUS.UnlockPending) item.sentCode = item.codes[0];
        await publish(`Lender published the code for the ${thing}`, item.codes[0]);
      },
      fake: () =>
        publish(`Lender published a fake code for the ${thing}`, bytesToHex(crypto.getRandomValues(new Uint8Array(16)))),
      copy: () => navigator.clipboard.writeText(item.sentCode),
    });

    const panel = $("device-template").content.cloneNode(true).firstElementChild;
    panel.classList.add(thing);
    panel.querySelector("h2").textContent = `Buyer's ${thing}`;
    const message = panel.querySelector(".message");
    const say = (text, tone) => Object.assign(message, { textContent: text, className: `message ${tone}` });
    const left = () => item.loan.terms.count - item.loan.paid;
    wire(panel, {
      pay: () =>
        step(
          `${name} buyer paid ${money(TERMS.installment * BigInt(left()))} TUSD`,
          owner,
          "pay",
          { payer: owner.keypair.publicKey(), loan_id, count: left() },
          say,
        ),
      upi: async () => {
        const count = left();
        const bytes = await read(owner.client, "receipt_message", { loan_id, paid_before: item.loan.paid, count });
        const signature = state.upi.sign(bytes);
        await step(
          `${name} buyer paid by UPI (simulated), proven by a signed receipt`,
          owner,
          "pay_with_receipt",
          { loan_id, count, signature },
          say,
        );
      },
      claim: () => step(`${name} buyer claimed compensation`, owner, "claim", { loan_id }, say),
    });
    panel.querySelector("[data-do=net]").addEventListener("change", (event) => {
      item.offline = !event.target.checked;
      say(item.offline ? "Offline. The device can still check a typed code." : "Back online.", "");
      poll();
    });
    panel.querySelector(".unlock").addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = event.target.querySelector("input");
      if (!item.device.locked) return say(`The ${thing} is already open.`, "");
      if (await item.device.enter(input.value)) {
        input.value = "";
        say(`Right code. The ${thing} checked it by itself${item.offline ? ", without internet" : ""}.`, "good");
      } else {
        say("Wrong code. The device checked it by itself.", "bad");
      }
      draw();
    });

    Object.assign(item, { control, panel });
    controls.push(control);
    devices.push(panel);
  }
  $("controls").replaceChildren(...controls);
  $("devices").replaceChildren(...devices);
}

// ------------------------------------------------------------------- display

const ICON = {
  open: '<path d="M7 11V7a5 5 0 0 1 9.6-2"/><rect x="4" y="11" width="16" height="10" rx="2"/>',
  scooter: '<circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.5 18h7c0-3 1.500-4.500 3.500-5L16 4h-3M4 13h6l1 5"/>',
  shut: '<path d="M7 11V7a5 5 0 0 1 10 0v4"/><rect x="4" y="11" width="16" height="10" rx="2"/>',
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "aria-hidden": "true",
  })) svg.setAttribute(key, value);
  svg.innerHTML = ICON[name];
  return svg;
}
const line = (text, className = "") => el("p", { textContent: text, className });

function screenFor(item, now) {
  const { loan, device, name } = item;
  const got = loan.comp_total - loan.owed - loan.credit;
  if (!device.locked) {
    const lines = [icon(name === "Phone" ? "open" : "scooter"), el("strong", { textContent: name === "Phone" ? "Phone is open" : "Ready to ride" })];
    if (got > 0n) lines.push(line(`+${money(got)} TUSD`, "big"), line("paid to you because it opened late"));
    if (loan.status === STATUS.Closed) lines.push(line("Fully paid. It can never be locked again."));
    return ["open", lines];
  }
  if (loan.status !== STATUS.UnlockPending || item.offline) {
    const text = item.offline ? "No internet. Type the code from your lender." : "Pay what is overdue to start the clock.";
    return ["locked", [icon("shut"), el("strong", { textContent: `${name} is locked` }), line(text)]];
  }
  const { secondsLeft, units, earned } = compensation(loan, POLICY, now);
  const lines = [icon("shut"), el("strong", { textContent: "You have paid" })];
  if (secondsLeft > 0) lines.push(line(`${Math.ceil(secondsLeft)}s`, "big"), line("left for the lender to unlock"));
  else {
    lines.push(line(`${money(earned)} TUSD`, "big"), line(`earned by you: ${units} late ${units === 1 ? "hour" : "hours"} started`));
    if (got > 0n) lines.push(line(`${money(got)} TUSD already received`));
  }
  return ["waiting", lines];
}

function lenderText({ loan }, now) {
  const wait = (time) => Math.ceil(Number(time) - now);
  switch (loan.status) {
    case STATUS.Active: {
      const due = dueAt(loan);
      if (now <= due) return `Instalment due in ${Math.min(wait(due), Number(TERMS.period))} days.`;
      const hasNotice = loan.notice_at != null;
      const lockAt = Math.max(
        due + Number(POLICY.lock_after),
        hasNotice ? Number(loan.notice_at + POLICY.notice_period) : 0,
      );
      const notice = hasNotice ? "Notice sent." : "No notice sent.";
      if (now < lockAt) return `Overdue. ${notice} Lock allowed in ${wait(lockAt)} days.`;
      return `Overdue. ${notice} ${hasNotice ? "Lock allowed now." : "A lock needs one first."}`;
    }
    case STATUS.Locked:
      return "Locked. The buyer has not paid yet.";
    case STATUS.UnlockPending: {
      const { secondsLeft, earned } = compensation(loan, POLICY, now);
      return secondsLeft > 0
        ? `Buyer has paid. Unlock within ${Math.ceil(secondsLeft)}s or pay.`
        : `Late. This has cost ${money(earned)} TUSD so far.`;
    }
    default:
      return "Fully paid. This loan is closed.";
  }
}

function draw() {
  if (!state.items.length || !state.fleet) return;
  const now = chainNow() - LEDGER_LAG;
  $("bond").textContent = money(state.fleet.bond);
  $("reserved").textContent = money(state.fleet.reserved);
  for (const item of state.items) {
    if (!item.loan) continue;
    item.control.querySelector(".state").textContent = lenderText(item, now);
    const code = item.control.querySelector(".code");
    code.hidden = !item.sentCode;
    if (item.sentCode) code.querySelector("code").textContent = item.sentCode;
    const [view, lines] = screenFor(item, now);
    const screen = item.panel.querySelector(".screen");
    screen.dataset.view = view;
    screen.replaceChildren(...lines);
  }
}

let polling = null;
/** Reads the contract. Calls that overlap share one read. */
function poll() {
  polling ??= readAll().finally(() => (polling = null));
  return polling;
}

async function readAll() {
  const items = state.items;
  if (!items.length) return;
  try {
    const [fleet, ...loans] = await Promise.all([
      read(state.lender.client, "get_fleet", { fleet_id: state.fleetId }),
      ...items.map((item) => read(item.owner.client, "get_loan", { loan_id: item.loanId })),
      syncClock(),
    ]);
    state.fleet = fleet;
    for (const [i, item] of items.entries()) {
      item.loan = loans[i];
      if (item.offline) continue;
      const locked = item.loan.status === STATUS.Locked || item.loan.status === STATUS.UnlockPending;
      await item.device.sync({ locked, tip: bytesToHex(item.loan.tip) });
    }
    if ($("address").value === state.lender.keypair.publicKey()) await showCard();
  } catch (error) {
    console.warn("Could not read testnet, trying again", error);
  }
  draw();
}
setInterval(poll, POLL_MS);
setInterval(draw, 250);

// --------------------------------------------------------------- report card

async function showCard() {
  await connect();
  const r = await read(state.base, "get_record", { lender: $("address").value.trim() });
  const finished = r.on_time + r.late;
  const headline = finished
    ? `${r.on_time} of ${finished} ${finished === 1 ? "unlock" : "unlocks"} on time`
    : "No finished unlocks yet";
  const waiting = r.waiting ? `, ${r.waiting} paid but still locked` : "";
  const rows = [
    ["Devices locked", r.locks],
    ["Unlocked on time", r.on_time],
    ["Unlocked late", r.late],
    ["Paid, still waiting", r.waiting],
    ["Late units", r.late_units],
    ["Compensation owed or paid", `${money(r.compensation)} TUSD`],
  ];
  const list = el("dl");
  for (const [name, value] of rows) list.append(el("dt", { textContent: name }), el("dd", { textContent: `${value}` }));
  $("card").replaceChildren(line(headline + waiting, "headline"), list);
}

$("lookup").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await showCard();
  } catch (error) {
    console.error(error);
    $("card").replaceChildren(line("Could not read that address. Check it and try again.", "bad"));
  }
});

$("contract").href = contractLink(deployment.contractId);
// Until a round starts, show the lender that was late in the saved test run.
$("address").value = new URLSearchParams(location.search).get("lender") ?? savedRun.cases[1].lender ?? "";
if ($("address").value) $("lookup").requestSubmit();
