// The page: shows the current scene and passes button presses on.
// story.js decides what a scene says, session.js talks to Stellar.
import "@fontsource/baloo-2/latin-700.css";
import "@fontsource/mukta/latin-400.css";
import "@fontsource/mukta/latin-600.css";
import deployment from "../../testnet.json";
import savedRun from "../../testnet-run.json";
import * as art from "./art.js";
import { BOND, CHECKS, DOLLAR, dollars, refusal } from "./rules.js";
import { CHAPTERS, scene } from "./story.js";

const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const TICK_MS = 250;
const CLOCK_SYNC_MS = 5000;
const SETUP_STEPS = 3;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
/** Touches the page only if the text is new, so that ticks stay cheap. */
const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};

function showScreen(root, { look, big, small }) {
  root.dataset.look = look;
  setText(root.querySelector(".big"), big);
  setText(root.querySelector(".small"), small);
}

// ------------------------------------------------------------------- story

let chain = null; // session.js, once it is loaded
let session = null; // a promise, shared by all rounds
let round = null; // what the page shows now
let sent = 0;

const TOLD = { lock: "Locking", notice: "Sending", pay: "Paying", upi: "Paying", open: "Opening", fake: "Sending", claim: "Paying" };

/** Adds a step to the proof, for readers who want to look behind the story. */
function note({ text, method, fee, link, refused }) {
  const title = link ? text : `The contract refused a call (error ${refused})`;
  const outcome = link ? `Fee ${(Number(fee) / 1e7).toFixed(4)} XLM.` : refusal(refused);
  const item = el("li", {}, el("strong", { textContent: title }));
  if (link) item.append(" ", el("a", { href: link, target: "_blank", rel: "noreferrer", textContent: "See the transaction" }));
  item.append(el("p", {}, el("code", { textContent: method }), ` ${CHECKS[method]} ${outcome}`));
  $("log").append(item);
  if (link) sent++;
  setText($("count"), String(sent));
}

/** The accounts and the lender's rules. Made once, for all rounds. */
function openSession() {
  session ??= import("./session.js")
    .then((module) => {
      chain = module;
      return module.Session.open(note, () => {
        if (round && !round.deal) round.steps = Math.max(round.steps, 1);
        draw();
      });
    })
    .catch((error) => {
      session = null;
      throw error;
    });
  return session;
}

/** Gets the accounts, the jar and the offer ready while the intro is read. */
async function prepare(mine) {
  const onStep = () => {
    mine.steps++;
    draw();
  };
  const ready = await openSession();
  if (mine !== round) return; // left before it began
  mine.steps = 2;
  mine.deal = await ready.offer(mine.thing, onStep);
}

function begin(thing) {
  const mine = { thing, page: 0, steps: 0, deal: null, triedLock: false, stalling: false, busy: null, answer: null };
  round = mine;
  mine.ready = prepare(mine);
  mine.ready.catch((error) => console.error(error)); // reported when Asha agrees
  $("device").innerHTML = art.device(thing);
  $("home").hidden = true;
  $("play").hidden = false;
  scrollTo(0, 0);
  draw();
  $("title").focus({ preventScroll: true });
}

function leave() {
  round = null;
  $("play").hidden = true;
  $("home").hidden = false;
  scrollTo(0, 0);
}

/** Steps that need no transaction. */
const LOCAL = {
  next: (mine) => void mine.page++,
  wait: (mine) => void (mine.stalling = true),
  again: (mine) => begin(mine.thing),
  other: (mine) => begin(mine.thing === "phone" ? "scooter" : "phone"),
};

const DEVICE = {
  code: async (mine) => {
    if (!(await mine.deal.enterCode())) throw new Error("The device refused the real code");
  },
  wrong: async (mine) => {
    if (await mine.deal.enterWrongCode()) throw new Error("The device took a wrong code");
    mine.answer = { text: `Wrong code. The ${mine.thing} checked it by itself and stays locked.` };
  },
};

async function press(id) {
  const mine = round;
  if (!mine || mine.busy) return;
  mine.answer = null;
  if (LOCAL[id]) {
    LOCAL[id](mine);
    return draw();
  }
  mine.busy = id;
  draw();
  try {
    if (DEVICE[id]) await DEVICE[id](mine);
    else if (id === "agree") await agree(mine);
    else await mine.deal[id]();
  } catch (error) {
    mine.answer = { text: explain(error, id, mine) };
  }
  if (mine.deal && !DEVICE[id]) await refresh(mine);
  mine.busy = null;
  if (mine !== round) return;
  draw();
  if (mine.answer) nudge();
}

async function agree(mine) {
  try {
    await mine.ready;
  } catch (error) {
    mine.steps = 0;
    mine.ready = prepare(mine); // so that pressing again can work
    mine.ready.catch(() => {});
    throw error;
  }
  await mine.deal.accept();
}

function explain(error, id, mine) {
  if (chain && error instanceof chain.Refused) {
    if (id === "lock") mine.triedLock = true;
    return `The contract said no. ${refusal(error.code)}`;
  }
  console.error(error);
  return "The test network did not answer. Please press the button again.";
}

/** The state may be one step old after a failure, so this tries twice. */
async function refresh(mine) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await mine.deal.refresh();
    } catch (error) {
      console.warn("Could not read the contract", error);
    }
  }
  mine.answer = { text: "The test network is slow. What you see may be a step behind." };
}

// ----------------------------------------------------------------- display

let timer = 0;
let syncedAt = 0;

function draw() {
  clearTimeout(timer);
  const mine = round;
  if (!mine) return;
  const { deal } = mine;
  const now = deal?.loan ? chain.chainNow() : 0;
  const view = {
    thing: mine.thing,
    page: mine.page,
    triedLock: mine.triedLock,
    stalling: mine.stalling,
    loan: deal?.loan ?? null,
    offline: deal?.offline ?? false,
    deviceLocked: deal?.device.locked ?? false,
    deviceFull: deal?.device.full ?? false,
  };
  const current = scene(view, now);
  show(mine, current);
  if (current.stale && !mine.busy && !mine.checking) {
    mine.checking = true; // time alone has changed what the contract says
    refresh(mine).finally(() => (mine.checking = false));
  }
  if (current.ticking) {
    if (Date.now() - syncedAt > CLOCK_SYNC_MS) {
      syncedAt = Date.now();
      chain.syncClock().catch(() => {}); // the local clock carries on
    }
    timer = setTimeout(draw, TICK_MS);
  }
}

function show(mine, s) {
  const { deal } = mine;
  const play = $("play");
  play.dataset.mood = s.mood;
  play.dataset.role = s.role ?? "";
  play.classList.toggle("busy", Boolean(mine.busy));
  showScreen($("device"), s.screen);

  if (mine.key !== s.key) {
    mine.key = s.key;
    const caption = $("caption");
    caption.classList.remove("enter");
    void caption.offsetWidth; // restarts the entrance
    caption.classList.add("enter");
    $("list").replaceChildren(...(s.list ?? []).map((text) => el("li", { textContent: text })));
    for (const [i, node] of [...$("chapters").children].entries()) {
      node.className = i < s.chapter ? "past" : i === s.chapter ? "here" : "";
      if (i === s.chapter) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    }
    if (s.done) showOwnRecord(mine);
    else $("record").hidden = true;
  }
  setText($("title"), s.title);
  setText($("text"), s.text ?? "");
  $("text").hidden = !s.text;

  $("timer").hidden = !s.timer;
  if (s.timer) {
    setText($("timer").querySelector("span"), s.timer.text);
    $("timer").style.setProperty("--part", Math.min(1, Math.max(0, s.timer.part)).toFixed(3));
  }
  // An answer belongs to the scene it was given in.
  if (mine.answer && !mine.busy) {
    mine.answer.key ??= s.key;
    if (mine.answer.key !== s.key) mine.answer = null;
  }
  setText($("answer"), mine.answer?.text ?? "");
  showActions(mine, s.actions);
  showMoney(mine);

  const online = !deal?.offline;
  $("net").hidden = !deal?.device.locked || s.key === "end";
  setText($("net"), online ? `Switch off the ${mine.thing}'s internet` : `Switch the ${mine.thing}'s internet back on`);
  $("net").disabled = Boolean(mine.busy);
  $("sheet-link").hidden = s.done !== true;
  if (deal) $("sheet-link").href = `proof.html#${deal.id}`;
  $("pair").hidden = !deal || mine.thing !== "phone" || s.done === true;
}

/** Rebuilds the buttons only when they change, so a click is never lost. */
function showActions(mine, actions) {
  const waiting = mine.busy === "agree" && mine.steps < SETUP_STEPS;
  const signature = JSON.stringify([actions, mine.busy, waiting && mine.steps]);
  const box = $("actions");
  if (box.dataset.signature === signature) return;
  box.dataset.signature = signature;
  const hadFocus = box.contains(document.activeElement);
  box.replaceChildren(
    ...actions.map(([id, label], i) => {
      const button = el("button", { className: i ? "" : "main", textContent: label, disabled: Boolean(mine.busy) });
      button.dataset.do = id;
      if (mine.busy === id) {
        button.classList.add("sending");
        if (waiting) button.textContent = `Getting ready, step ${mine.steps + 1} of ${SETUP_STEPS}`;
        else if (TOLD[id]) button.textContent = `${TOLD[id]}, about 5 seconds`;
        else if (id === "agree") button.textContent = "Signing, about 5 seconds";
      }
      return button;
    }),
  );
  // Keyboard users stay where they were. A disabled button cannot hold focus.
  if (hadFocus) (box.querySelector("button:enabled") ?? $("title")).focus({ preventScroll: true });
  else if (document.activeElement === $("title") && mine.refocus) box.querySelector("button:enabled")?.focus({ preventScroll: true });
  mine.refocus = Boolean(mine.busy) && (hadFocus || mine.refocus);
}

function showMoney(mine) {
  const { deal } = mine;
  const filled = Boolean(deal?.fleet);
  const bond = deal?.fleet?.bond ?? 0n;
  const received = deal?.loan ? deal.loan.comp_total - deal.loan.owed - deal.loan.credit : 0n;
  setText($("bond"), filled ? `Jar: ${dollars(bond)}` : "Filling the jar");
  $("lender").style.setProperty("--level", String(Number(bond) / Number(BOND)));
  setText($("earned"), received > 0n ? `Got ${dollars(received)}` : "");
  if (received > (mine.received ?? 0n)) fly($("lender").querySelector(".jar"), $("asha").querySelector(".person"), received - (mine.received ?? 0n));
  mine.received = received;
}

/** Coins travel from one place to another, one per dollar. */
function fly(from, to, amount) {
  if (calm.matches) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const x = b.x + b.width / 2 - a.x - a.width / 2;
  const y = b.y + b.height / 2 - a.y - a.height / 2;
  const count = Math.min(12, Number(amount / DOLLAR));
  for (let i = 0; i < count; i++) {
    const coin = el("i", { className: "coin" });
    coin.style.left = `${a.x + a.width / 2 + scrollX}px`;
    coin.style.top = `${a.y + a.height / 2 + scrollY}px`;
    document.body.append(coin);
    coin.animate(
      [
        { transform: "translate(-50%, -50%) scale(.6)" },
        { transform: `translate(calc(-50% + ${x / 2}px), calc(-50% + ${y / 2 - 110}px)) scale(1.2)`, offset: 0.5 },
        { transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) scale(.6)` },
      ],
      { duration: 900, delay: i * 110, easing: "ease-in-out", fill: "both" },
    ).finished.finally(() => coin.remove());
  }
}

/** The device shakes its head when something is refused. */
function nudge() {
  if (calm.matches) return;
  $("device").animate({ transform: ["none", "translateX(-9px)", "translateX(9px)", "translateX(-5px)", "none"] }, 380);
}

// ----------------------------------------------------------- lender record

function recordView(r) {
  const finished = r.on_time + r.late;
  const title = finished
    ? `Opened on time ${r.on_time} out of ${finished} ${finished === 1 ? "time" : "times"}`
    : "No device opened yet";
  const dots = el("div", { className: "dots" });
  dots.setAttribute("aria-hidden", "true");
  for (const [name, count] of [["good", r.on_time], ["late", r.late], ["stuck", r.waiting]])
    for (let i = 0; i < Math.min(count, 20); i++) dots.append(el("i", { className: name }));
  const nodes = [el("h3", { textContent: title }), dots];
  if (r.waiting) nodes.push(el("p", { className: "stuck", textContent: `${r.waiting} paid but still locked` }));
  nodes.push(
    el("p", {
      textContent: r.compensation > 0n
        ? `Late openings have cost this lender ${dollars(r.compensation)}.`
        : "This lender has never had to pay for being late.",
    }),
  );
  return nodes;
}

async function showOwnRecord(mine) {
  try {
    const { lender } = await session;
    const record = await chain.readRecord(lender.address);
    if (mine !== round || mine.key !== "end") return;
    $("record").replaceChildren(el("p", { textContent: "What the next buyer will see about this lender:" }), ...recordView(record));
    $("record").hidden = false;
    $("address").value = lender.address;
  } catch (error) {
    console.warn("Could not read the record", error); // an extra, the story is complete without it
  }
}

$("lookup").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  button.classList.add("sending");
  try {
    chain ??= await import("./session.js");
    $("result").replaceChildren(...recordView(await chain.readRecord($("address").value.trim())));
  } catch (error) {
    console.error(error);
    $("result").replaceChildren(el("p", { textContent: "We could not read that address. Check it and try again." }));
  } finally {
    button.disabled = false;
    button.classList.remove("sending");
  }
});

// ------------------------------------------------------------------- start

$("poster").innerHTML = `${art.jar("poster-jar")}${art.device("phone")}${art.asha()}`;
$("how-jar").innerHTML = art.jar("how-jar-clip");
$("lender").querySelector(".who").innerHTML = art.lender();
$("lender").querySelector(".pot").innerHTML = art.jar("stage-jar");
$("asha").querySelector(".who").innerHTML = art.asha();
$("chapters").append(...CHAPTERS.map((name) => el("li", { textContent: name })));
$("contract").href = `https://stellar.expert/explorer/testnet/contract/${deployment.contractId}`;
$("address").value = savedRun.cases[1].lender;

// The poster tells the whole idea in four pictures.
const POSTER = [
  ["locked", { look: "locked", big: "Locked", small: "Pay $40" }],
  ["waiting", { look: "waiting", big: "Paid", small: "Waiting to open" }],
  ["waiting", { look: "waiting", big: "+$3", small: "1 hour late" }],
  ["open", { look: "open", big: "Open", small: "You got $3" }],
];
let frame = calm.matches ? 2 : 0;
function turnPoster() {
  if (!$("home").hidden && !document.hidden) {
    const [mood, screen] = POSTER[frame++ % POSTER.length];
    $("poster").dataset.mood = mood;
    showScreen($("poster").querySelector(".phone"), screen);
  }
  if (!calm.matches) setTimeout(turnPoster, 2200);
}
turnPoster();

for (const button of document.querySelectorAll("[data-pick]"))
  button.addEventListener("click", () => begin(button.dataset.pick));
$("home-button").addEventListener("click", leave);
$("actions").addEventListener("click", (event) => {
  const id = event.target.closest("button")?.dataset.do;
  if (id) press(id);
});
// The first sign of a visitor starts the setup, which takes a while.
for (const sign of ["pointermove", "pointerdown", "keydown", "scroll"])
  addEventListener(sign, () => openSession().catch(() => {}), { once: true, passive: true });

$("pair").addEventListener("click", async () => {
  const { deal } = round;
  const link = new URL(`phone.html#${deal.link}`, location.href).href;
  const { default: qrcode } = await import("qrcode-generator");
  const code = qrcode(0, "M");
  code.addData(link);
  code.make();
  $("qr").innerHTML = code.createSvgTag({ scalable: true, margin: 2 });
  $("pair-link").href = link;
  $("pairing").showModal();
});

$("net").addEventListener("click", async () => {
  const mine = round;
  if (mine.busy) return;
  mine.deal.offline = !mine.deal.offline;
  mine.answer = null;
  if (!mine.deal.offline) {
    mine.busy = "net";
    draw();
    await refresh(mine);
    mine.busy = null;
  }
  draw();
});
