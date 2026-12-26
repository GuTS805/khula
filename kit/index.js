// Khula device kit: the part that runs on the locked device.
//
// It has no dependencies and trusts nobody. A device stores one public value,
// the tip. An unlock code is right only if hashing it gives that tip, so the
// device can check a code without internet and without asking the lender.

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Reads a code typed by a person. Returns 32 hex digits, or null. */
export function cleanCode(text) {
  const code = String(text).replace(/[\s-]/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(code) ? code : null;
}

/** The tip that belongs to a code: the first 16 bytes of its SHA-256. */
export async function tipOf(code) {
  const clean = cleanCode(code);
  if (!clean) throw new TypeError("A code is 32 hex digits");
  const bytes = Uint8Array.from(clean.match(/../g), (pair) => parseInt(pair, 16));
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).subarray(0, 16));
}

/**
 * Makes the lender's secret codes for one device.
 * `codes[0]` opens the first lock, `codes[1]` the second, and so on.
 */
export async function makeCodes(count) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("count must be at least 1");
  const chain = [toHex(crypto.getRandomValues(new Uint8Array(16)))];
  while (chain.length <= count) chain.push(await tipOf(chain.at(-1)));
  const tip = chain.pop();
  return { tip, codes: chain.reverse() };
}

/** What a phone can always do, however strict the lock is. */
export const ALWAYS = ["incoming-calls", "sms", "emergency"];
/** What stays on as well while the lock is only limited. */
export const UNTIL_FULL = ["outgoing-calls"];

export class Device {
  /** `tip` is set in the factory or shop, before the borrower accepts. */
  constructor(tip, { locked = false, full = false, maxMissed = 120 } = {}) {
    this.tip = cleanCode(tip);
    if (!this.tip) throw new TypeError("A tip is 32 hex digits");
    this.locked = locked;
    this.full = locked && full;
    this.maxMissed = maxMissed;
  }

  /** Whether the device must offer a function now. */
  can(feature) {
    return !this.locked || ALWAYS.includes(feature) || (!this.full && UNTIL_FULL.includes(feature));
  }

  /** Tries a code by hand. Works offline. Returns true if the device opened. */
  async enter(text) {
    const code = cleanCode(text);
    if (!this.locked || !code || (await tipOf(code)) !== this.tip) return false;
    this.tip = code;
    this.locked = this.full = false;
    return true;
  }

  /**
   * Follows the contract. `chain` is what the contract says now:
   * `{ locked: boolean, full: boolean, tip: string }`. Without `full`, a lock
   * is limited, so a device never does more than it was told.
   *
   * A lock counts only for the tip this device holds. So a lock that was
   * already opened by hand, or one meant for another device, is ignored.
   */
  async sync(chain) {
    const chainTip = cleanCode(chain.tip);
    if (!chainTip) throw new TypeError("The contract sent no valid tip");
    if (chainTip !== this.tip) {
      if (!(await this.#leadsToMyTip(chainTip))) return this.locked;
      this.tip = chainTip; // the lender has published newer codes
    }
    this.locked = chain.locked;
    this.full = chain.locked && chain.full === true;
    return this.locked;
  }

  async #leadsToMyTip(code) {
    for (let i = 0; i < this.maxMissed; i++) {
      code = await tipOf(code);
      if (code === this.tip) return true;
    }
    return false;
  }
}
