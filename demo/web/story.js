// The story, as a pure function: what the contract and the device say now goes
// in, one scene for the page comes out. Nothing here touches the page or the
// network, so every scene can be tested.
import {
  BOND,
  LEDGER_LAG,
  MINUTES_PER_SECOND,
  POLICY,
  STATUS,
  TERMS,
  compensation,
  dollars,
  dueAt,
  fullAt,
  lockableAt,
} from "./rules.js";

export const CHAPTERS = ["Bought", "Missed", "Locked", "Paid", "Open"];

const PRICE = dollars(TERMS.installment);
const FEE = dollars(POLICY.comp_per_unit);

/** `part` of a 30-day wait, in whole days. */
const days = (part) => {
  const n = Math.min(30, Math.max(1, Math.ceil(part * 30)));
  return `${n} ${n === 1 ? "day" : "days"}`;
};
const time = (minutes) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

const OPEN = { look: "open", big: "Open", small: "Hello, Asha" };
const NO_NET = { look: "locked", big: "Locked", small: "No internet" };

function intro({ thing, page }) {
  const scene = { chapter: 0, mood: "open", screen: OPEN };
  if (page === 0) {
    return {
      ...scene,
      key: "meet",
      title: `Asha has a new ${thing}.`,
      text: `She is buying it in instalments. One last payment of ${PRICE} is left. If she misses it, the lender can lock the ${thing} from far away.`,
      actions: [["next", "Next"]],
    };
  }
  if (page === 1) {
    return {
      ...scene,
      key: "jar",
      title: `The lender puts ${dollars(BOND)} in a jar.`,
      text: `It is the lender's own money. If Asha pays and the ${thing} stays locked, the jar pays her.`,
      actions: [["next", "Next"]],
    };
  }
  return {
    ...scene,
    key: "deal",
    role: "asha",
    title: "You are Asha. Is this deal fair?",
    list: [
      "No lock until a payment is 30 days late, and never without a warning.",
      `Once you pay, the lender has 1 hour to open the ${thing}.`,
      `After that, you get ${FEE} for every hour you wait.`,
    ],
    actions: [["agree", "Yes, I agree"]],
  };
}

function beforeLock({ thing, loan, triedLock }, clock) {
  // A button appears only once the last closed ledger agrees that it is time.
  const now = clock - LEDGER_LAG;
  const scene = { role: "lender", mood: "open", screen: OPEN };
  const due = dueAt(loan);
  const missed = now > due;
  if (!triedLock) {
    return {
      ...scene,
      chapter: missed ? 1 : 0,
      key: "early",
      title: "Now you are the lender. Try to cheat.",
      text: missed
        ? `Asha's payment is late, but you have not warned her. Try to lock her ${thing} anyway.`
        : `Asha has done nothing wrong. Try to lock her ${thing} anyway.`,
      actions: [["lock", `Lock the ${thing}`]],
      ticking: !missed,
    };
  }
  if (!missed) {
    const left = (due - now) / (Number(loan.terms.period) + LEDGER_LAG);
    return {
      ...scene,
      chapter: 0,
      key: "month",
      title: `You can't. The ${thing} stays open.`,
      text: "The rules are held by a contract that the lender cannot change. Let us see what happens when a month goes by.",
      timer: { text: `Payment due in ${days(left)}`, part: 1 - left },
      actions: [],
      ticking: true,
    };
  }
  if (loan.notice_at == null) {
    return {
      ...scene,
      chapter: 1,
      key: "missed",
      title: "Asha missed her payment.",
      text: "You still cannot lock. First you have to warn her.",
      actions: [["notice", "Send a warning"]],
    };
  }
  const lockAt = lockableAt(loan, POLICY);
  if (now < lockAt) {
    const left = (lockAt - now) / (lockAt - due);
    return {
      ...scene,
      chapter: 1,
      key: "patience",
      title: "Asha is warned. Now you have to wait.",
      text: "She gets 30 days after the missed payment to find the money.",
      timer: { text: `Lock allowed in ${days(left)}`, part: 1 - left },
      actions: [],
      ticking: true,
    };
  }
  return {
    ...scene,
    chapter: 1,
    key: "allowed",
    title: "30 days have passed. You may lock it.",
    text: `The moment you lock it, ${dollars(TERMS.principal)} of the jar is set aside for Asha, in case you are slow to open it again.`,
    actions: [["lock", `Lock the ${thing}`]],
  };
}

function locked({ thing, loan, offline, deviceFull }, clock) {
  const scene = {
    key: "locked",
    chapter: 2,
    role: "asha",
    mood: "locked",
    title: `You are Asha. Your ${thing} is locked.`,
    text: "Today you have the money. The moment you pay, a clock starts for the lender.",
    screen: offline ? NO_NET : { look: "locked", big: "Locked", small: `Pay ${PRICE}` },
    actions: [["pay", `Pay ${PRICE}`], ["upi", "Pay by UPI (simulated)"]],
  };
  if (thing !== "phone") return scene;
  if (deviceFull) {
    return {
      ...scene,
      text: "60 days have passed, so you cannot call out. SMS, calls to you and emergency help must still work.",
      screen: offline ? NO_NET : { ...scene.screen, small: "SOS still works" },
    };
  }
  const left = (fullAt(loan, POLICY) - clock + LEDGER_LAG) / Number(POLICY.full_after - POLICY.lock_after);
  return {
    ...scene,
    text: "Games are off, but calls, SMS and emergency help still work. The moment you pay, a clock starts for the lender.",
    screen: offline ? NO_NET : { ...scene.screen, small: "Calls still work" },
    timer: { text: `Stricter lock allowed in ${days(left)}`, part: 1 - left },
    ticking: true,
    stale: left <= 0 && !offline,
  };
}

function waiting({ thing, loan, offline, stalling }, now) {
  const { secondsLeft, earned } = compensation(loan, POLICY, now);
  const scene = { chapter: 3, role: "lender", ticking: true };
  if (secondsLeft > 0) {
    const left = time(Math.ceil(secondsLeft * MINUTES_PER_SECOND));
    return {
      ...scene,
      key: stalling ? "stalling" : "paid",
      mood: "waiting",
      title: stalling ? "You keep her waiting." : `Asha has paid. Open her ${thing}.`,
      text: stalling
        ? `The jar is watching the clock. When the hour is over, it starts to owe her money.`
        : "You are the lender again. Open it within the hour, or see what happens if you don't.",
      timer: { text: `${left} left`, part: secondsLeft / Number(POLICY.unlock_window) },
      screen: offline ? NO_NET : { look: "waiting", big: left, small: "left to open" },
      actions: stalling
        ? [["open", `Open the ${thing}`]]
        : [["open", `Open the ${thing}`], ["wait", "Keep her waiting"]],
    };
  }
  // A claim runs against a ledger that is a few seconds old.
  const claimable = compensation(loan, POLICY, now - LEDGER_LAG).earned > loan.comp_total;
  return {
    ...scene,
    key: "late",
    mood: "waiting",
    title: `You are late. Asha has earned ${dollars(earned)}.`,
    text: `The money comes out of your jar, with ${FEE} more for every hour that starts. A fake code will not save you.`,
    timer: { text: `${time(Math.max(1, Math.floor(-secondsLeft * MINUTES_PER_SECOND)))} late`, part: 1 },
    screen: offline ? NO_NET : { look: "waiting", big: `+${dollars(earned)}`, small: "for waiting" },
    actions: [
      ["open", `Open the ${thing}`],
      ["fake", "Send a fake code"],
      ...(claimable ? [["claim", "Pay Asha from the jar now"]] : []),
    ],
  };
}

export function scene(view, now) {
  const { thing, loan, deviceLocked, offline } = view;
  if (!loan || loan.status === STATUS.Offered) return intro(view);
  if (loan.status === STATUS.Active) return beforeLock(view, now);
  if (loan.status === STATUS.Locked) return locked(view, now);
  if (loan.status === STATUS.UnlockPending) return waiting(view, now);

  const received = loan.comp_total - loan.owed - loan.credit;
  if (deviceLocked) {
    return {
      key: "code",
      chapter: 3,
      role: "asha",
      mood: "locked",
      title: `Your ${thing} has no internet.`,
      text: `The lender has sent the code, and you got it by SMS (simulated). The ${thing} can check it by itself.`,
      screen: NO_NET,
      actions: [["code", "Type in the code"], ["wrong", "Type in a wrong code"]],
    };
  }
  return {
    key: "end",
    chapter: 4,
    mood: "open",
    title: received > 0n ? `Open, and Asha got ${dollars(received)}.` : "Open on time.",
    text:
      received > 0n
        ? `The lender was late, so the jar paid. The ${thing} is fully paid now, so it can never be locked again.`
        : `The lender kept the promise, so the jar is untouched. The ${thing} is fully paid now, so it can never be locked again.`,
    screen: { look: "open", big: received > 0n ? `+${dollars(received)}` : "Open", small: "Yours forever" },
    actions: [
      ["again", received > 0n ? "Play again, be on time" : "Play again, be late"],
      ["other", thing === "phone" ? "Try a scooter" : "Try a phone"],
    ],
    done: true,
  };
}
