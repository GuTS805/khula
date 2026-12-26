// A real phone that plays Asha's phone. It runs the device kit and asks the
// contract by itself. The page with the story never tells it anything.
import "@fontsource/baloo-2/latin-700.css";
import "@fontsource/mukta/latin-400.css";
import "@fontsource/mukta/latin-600.css";
import { lock } from "./art.js";
import { scene } from "./story.js";

const ASK_MS = 2500;
const TICK_MS = 500;
const FUNCTIONS = [
  ["emergency", "SOS"],
  ["incoming-calls", "Get calls"],
  ["sms", "SMS"],
  ["outgoing-calls", "Make calls"],
  ["games", "Games"],
];

const $ = (selector) => document.querySelector(selector);
$("#lock").innerHTML = lock;
let chain;
let phone;

function draw() {
  if (!phone?.loan) return;
  const { device, loan } = phone;
  const { screen } = scene(
    { thing: "phone", page: 0, triedLock: true, loan, deviceLocked: device.locked, deviceFull: device.full },
    chain.chainNow(),
  );
  document.body.dataset.look = screen.look;
  $(".big").textContent = screen.big;
  $(".small").textContent = screen.small;
  $("#can").replaceChildren(
    ...FUNCTIONS.map(([name, label]) => {
      const item = document.createElement("li");
      item.className = device.can(name) ? "on" : "off";
      item.textContent = `${label} ${device.can(name) ? "on" : "off"}`;
      return item;
    }),
  );
}

async function ask() {
  try {
    if (!document.hidden) {
      await phone.refresh();
      $("#link").textContent = "Follows the contract on Stellar testnet. Nothing on your real phone is locked.";
    }
  } catch (error) {
    console.warn(error);
    $("#link").textContent = "No connection. The phone stays as it is and keeps trying.";
  }
  draw();
  setTimeout(ask, ASK_MS);
}

try {
  chain = await import("./session.js");
  phone = new chain.PairedPhone(location.hash.slice(1));
  ask();
  setInterval(draw, TICK_MS);
} catch (error) {
  console.error(error);
  $(".big").textContent = "No phone here";
  $(".small").textContent = "Open this page with the code from the story.";
}
