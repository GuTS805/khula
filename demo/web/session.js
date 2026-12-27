// Everything that talks to Stellar testnet. The page loads this file, and the
// large Stellar SDK with it, only when somebody starts to play.
import { Keypair } from "@stellar/stellar-sdk";
import { Device, makeCodes } from "../../kit/index.js";
import deployment from "../../testnet.json";
import {
  Refused,
  assertTestnet,
  call,
  clientFor,
  createHolders,
  deployToken,
  loadContract,
  loanEvents,
  read,
  server,
  txLink,
} from "../stellar.mjs";
import { BOND, LOCK_LEVEL, POLICY, STATUS, TERMS, dollars } from "./rules.js";

export { Refused };

const randomId = () => crypto.getRandomValues(new BigUint64Array(1))[0];
const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
const bytesToHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const randomCode = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

// ------------------------------------------------------------------ reading

let contractLoading = null;
/** The contract, loaded once. A failed load can be tried again. */
function loadKhula() {
  contractLoading ??= assertTestnet()
    .then(() => loadContract(deployment.contractId))
    .catch((error) => {
      contractLoading = null;
      throw error;
    });
  return contractLoading;
}

export const readRecord = async (lender) => read(await loadKhula(), "get_record", { lender });

/** A loan's state, its lender's rules and its events, all read from the ledger. */
export async function readProof(loanId) {
  const khula = await loadKhula();
  const { loan } = await readLoan(khula, loanId);
  const fleet = await read(khula, "get_fleet", { fleet_id: loan.fleet_id });
  // The offer comes before the start. A day is more than the page ever needs.
  const since = Number(loan.start || BigInt(Math.floor(chainNow()))) - 86_400;
  const events = await loanEvents(deployment.contractId, loanId, since);
  return { loan, fleet, policy: fleet.policy, events, now: chainNow() };
}

let clockOffset = -Infinity;
/** Testnet's own time in seconds, moved forward by the local clock. */
export const chainNow = () => Date.now() / 1000 + clockOffset;

export async function syncClock() {
  const { closeTime } = await server.getLatestLedger();
  clockOffset = Math.max(clockOffset, Number(closeTime) - Date.now() / 1000);
}

// ------------------------------------------------------------------- people

/** Someone with an account. Their transactions go out one after another. */
class Person {
  #last = Promise.resolve();
  constructor(khula, keypair) {
    this.client = clientFor(khula, keypair);
    this.address = keypair.publicKey();
  }
  send(method, args) {
    const next = this.#last.then(() => call(this.client, method, args));
    this.#last = next.catch(() => {});
    return next;
  }
}

/** One lender with one jar, and the buyer. Lives as long as the page. */
export class Session {
  #lastOffer = Promise.resolve();

  /** Creates the accounts and the jar. `onStep` is called after each step. */
  static async open(record, onStep) {
    const [khula, { issuer, holders, asset, token }] = await Promise.all([loadKhula(), createHolders(3, "10000")]);
    onStep();
    const session = new Session();
    session.record = record;
    session.upi = Keypair.random();
    [session.lender, session.savings, session.buyer] = holders.map((keypair) => new Person(khula, keypair));
    session.fleetId = randomId();
    await Promise.all([
      deployToken(issuer, asset),
      session.#send("The lender fixed the rules for its loans", session.lender, "create_fleet", {
        id: session.fleetId,
        lender: session.lender.address,
        token,
        policy: POLICY,
        receipt_signer: session.upi.rawPublicKey(),
      }),
    ]);
    onStep();
    return session;
  }

  async #send(text, person, method, args) {
    try {
      const { hash, fee } = await person.send(method, args);
      this.record({ text, method, fee, link: txLink(hash) });
    } catch (error) {
      if (error instanceof Refused) this.record({ text, method, refused: error.code });
      throw error;
    }
  }

  /**
   * Fills the jar and offers a loan for a new device. Offers wait for each
   * other, because each one first looks at how full the jar is.
   */
  offer(thing, onStep) {
    const next = this.#lastOffer.then(() => this.#offer(thing, onStep));
    this.#lastOffer = next.catch(() => {});
    return next;
  }

  async #offer(thing, onStep) {
    const { lender, savings, buyer, fleetId } = this;
    const fleet = await read(lender.client, "get_fleet", { fleet_id: fleetId });
    const missing = BOND - (fleet.bond - fleet.reserved);
    // The jar is filled from the lender's second account, so that this and the
    // offer can go out together. One account sends one transaction at a time.
    const filled = missing > 0n
      ? this.#send(`The lender put ${dollars(missing)} in the jar`, savings, "deposit_bond", {
          from: savings.address,
          fleet_id: fleetId,
          amount: missing,
        })
      : Promise.resolve();
    const { tip, codes } = await makeCodes(TERMS.codes);
    const loanId = randomId();
    const offered = this.#send(`The lender offered a loan for the ${thing}`, lender, "offer_loan", {
      id: loanId,
      fleet_id: fleetId,
      borrower: buyer.address,
      terms: { ...TERMS, tip: hexToBytes(tip) },
    });
    await Promise.all([filled, offered]);
    const deal = new Deal(this, thing, loanId, new Device(tip), codes[0]);
    await deal.refresh();
    onStep();
    return deal;
  }

  /** For `Deal`: sends one step and notes it down. */
  step = (...args) => this.#send(...args);
}

/** What the contract says about a loan now, and how strict its lock may be. */
async function readLoan(client, loanId) {
  const args = { loan_id: loanId };
  const [loan, level] = await Promise.all([
    read(client, "get_loan", args),
    read(client, "lock_level", args),
    syncClock(),
  ]);
  return { loan, level };
}

/** Lets a device do what the contract says. */
function follow(device, { loan, level }) {
  const locked = loan.status === STATUS.Locked || loan.status === STATUS.UnlockPending;
  return device.sync({ locked, full: level === LOCK_LEVEL.Full, tip: bytesToHex(loan.tip) });
}

/** A real phone that plays the device. It only reads, through its own connection. */
export class PairedPhone {
  constructor(link) {
    const [loanId, tip] = link.split(".");
    this.loanId = BigInt(loanId);
    this.device = new Device(tip);
  }
  async refresh() {
    const state = await readLoan(await loadKhula(), this.loanId);
    await follow(this.device, state);
    this.loan = state.loan;
  }
}

/** One loan and its device, from the offer until it is paid off. */
export class Deal {
  offline = false;
  #session;
  #id;
  #code;

  constructor(session, thing, id, device, code) {
    this.#session = session;
    this.#id = id;
    this.#code = code;
    this.thing = thing;
    this.device = device;
    /** What another phone needs to follow this loan. Nothing in it is secret. */
    this.link = `${id}.${device.tip}`;
    this.id = String(id);
  }

  /** Reads the contract and lets the device follow it, if it is online. */
  async refresh() {
    const { lender, buyer, fleetId } = this.#session;
    const [fleet, state] = await Promise.all([
      read(lender.client, "get_fleet", { fleet_id: fleetId }),
      readLoan(buyer.client, this.#id),
    ]);
    this.fleet = fleet;
    this.loan = state.loan;
    if (!this.offline) await follow(this.device, state);
  }

  #by(person, text, method, args = {}) {
    return this.#session.step(text, this.#session[person], method, { loan_id: this.#id, ...args });
  }

  accept = () => this.#by("buyer", "Asha agreed to the deal", "accept_loan");
  notice = () => this.#by("lender", "The lender warned Asha", "post_notice");
  lock = () => this.#by("lender", `The lender locked the ${this.thing}`, "lock");
  pay = () =>
    this.#by("buyer", `Asha paid ${dollars(TERMS.installment)}`, "pay", {
      payer: this.#session.buyer.address,
      count: TERMS.count,
    });
  claim = () => this.#by("buyer", "The jar paid Asha for waiting", "claim");
  open = () => this.#publish(this.#code);
  fake = () => this.#publish(randomCode(), "The lender sent a fake code");

  /** A UPI payment, made up here, proven to the contract by a signed receipt. */
  async upi() {
    const { buyer, upi } = this.#session;
    const args = { loan_id: this.#id, paid_before: this.loan.paid, count: TERMS.count };
    const signature = upi.sign(await read(buyer.client, "receipt_message", args));
    await this.#by("buyer", "Asha paid by UPI (simulated), proven by a signed receipt", "pay_with_receipt", {
      count: TERMS.count,
      signature,
    });
  }

  #publish(code, text = `The lender sent the code that opens the ${this.thing}`) {
    return this.#by("lender", text, "unlock", { code: hexToBytes(code) });
  }

  /** The device checks a code by itself, without internet. */
  enterCode = () => this.device.enter(this.#code);
  enterWrongCode = () => this.device.enter(randomCode());
}
