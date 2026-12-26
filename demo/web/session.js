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
    const [khula, { issuer, holders, asset, token }] = await Promise.all([loadKhula(), createHolders(2, "10000")]);
    onStep();
    const session = new Session();
    session.record = record;
    session.upi = Keypair.random();
    [session.lender, session.buyer] = holders.map((keypair) => new Person(khula, keypair));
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
    const { lender, buyer, fleetId } = this;
    const fleet = await read(lender.client, "get_fleet", { fleet_id: fleetId });
    const missing = BOND - (fleet.bond - fleet.reserved);
    if (missing > 0n) {
      await this.#send(`The lender put ${dollars(missing)} in the jar`, lender, "deposit_bond", {
        from: lender.address,
        fleet_id: fleetId,
        amount: missing,
      });
    }
    onStep();
    const { tip, codes } = await makeCodes(TERMS.codes);
    const loanId = randomId();
    await this.#send(`The lender offered a loan for the ${thing}`, lender, "offer_loan", {
      id: loanId,
      fleet_id: fleetId,
      borrower: buyer.address,
      terms: { ...TERMS, tip: hexToBytes(tip) },
    });
    const deal = new Deal(this, thing, loanId, new Device(tip), codes[0]);
    await deal.refresh();
    onStep();
    return deal;
  }

  /** For `Deal`: sends one step and notes it down. */
  step = (...args) => this.#send(...args);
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
  }

  /** Reads the contract and lets the device follow it, if it is online. */
  async refresh() {
    const { lender, buyer, fleetId } = this.#session;
    const [fleet, loan, level] = await Promise.all([
      read(lender.client, "get_fleet", { fleet_id: fleetId }),
      read(buyer.client, "get_loan", { loan_id: this.#id }),
      read(buyer.client, "lock_level", { loan_id: this.#id }),
      syncClock(),
    ]);
    this.fleet = fleet;
    this.loan = loan;
    if (this.offline) return;
    const locked = loan.status === STATUS.Locked || loan.status === STATUS.UnlockPending;
    await this.device.sync({ locked, full: level === LOCK_LEVEL.Full, tip: bytesToHex(loan.tip) });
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
