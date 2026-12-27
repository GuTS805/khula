// A proof sheet for one loan, for a complaint or an audit. It reads the ledger
// and checks the lender by itself. Whoever opens the link gets the same answer.
import "@fontsource/baloo-2/latin-700.css";
import "@fontsource/mukta/latin-400.css";
import "@fontsource/mukta/latin-600.css";
import deployment from "../../testnet.json";
import { audit, rbiLimits } from "./audit.js";
import { STATUS, dollars } from "./rules.js";

const EVENTS = {
  loan_offered: () => "The lender offered the loan",
  loan_accepted: () => "The borrower agreed",
  notice_posted: () => "The lender sent a warning",
  device_locked: () => "The lender locked the device",
  payment_recorded: ({ data }) => (data.cured ? "The borrower paid everything that was due" : "The borrower paid a part"),
  compensation_paid: ({ data }) => `The bond paid the borrower ${dollars(data.amount)}`,
  device_unlocked: () => "The lender published the unlock code",
};
const STATES = {
  [STATUS.Offered]: "Offered, not accepted yet",
  [STATUS.Active]: "Open, instalments are running",
  [STATUS.Locked]: "Locked, a payment is missing",
  [STATUS.UnlockPending]: "Paid, but still locked",
  [STATUS.Closed]: "Fully paid",
};
const EXPLORER = "https://stellar.expert/explorer/testnet";
const clock = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });
const when = (seconds) => clock.format(seconds * 1000);

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const link = (path, textContent) =>
  el("a", { href: `${EXPLORER}/${path}`, target: "_blank", rel: "noreferrer", textContent });
const verdict = (ok, text) => el("li", { className: ok ? "yes" : "no" }, el("b", { textContent: ok ? "Yes. " : "No. " }), text);

function show(loanId, { loan, fleet, policy, now }, result) {
  $("facts").replaceChildren(
    ...[
      ["Loan", loanId],
      ["Now", STATES[loan.status]],
      ["Amount lent", `${dollars(loan.terms.principal)} in test money`],
      ["Lender", link(`account/${fleet.lender}`, fleet.lender)],
      ["Borrower", link(`account/${loan.borrower}`, loan.borrower)],
    ].flatMap(([name, value]) => [el("dt", { textContent: name }), el("dd", {}, value)]),
  );
  $("checks").replaceChildren(
    ...(result?.checks.length
      ? result.checks.map(({ ok, text }) => verdict(ok, text))
      : [el("li", { textContent: result ? "The device was never locked, so there is nothing to judge." : "Not checked: the test network keeps events for about a week, and this loan is older. Its state above is still current." })]),
  );
  $("rows").replaceChildren(
    ...(result?.rows ?? []).map((row) =>
      el("li", {}, el("time", { textContent: when(row.at) }), el("span", { textContent: EVENTS[row.name]?.(row) ?? row.name }), link(`tx/${row.tx}`, "Transaction")),
    ),
  );
  const limits = rbiLimits(policy);
  $("limits").replaceChildren(
    ...limits.map(({ ok, name, value, limit }) => verdict(ok, `${name}: ${value}. The limit: ${limit}.`)),
    ...(limits.every(({ ok }) => ok) ? [] : [el("li", { textContent: "This test loan runs on a fast clock, so that you do not have to wait for months." })]),
  );
  $("source").replaceChildren(
    `Read from Stellar testnet on ${when(now)}. The times are the ledger's. Neither the lender nor the borrower can change them. `,
    link(`contract/${deployment.contractId}`, "See the contract"),
  );
  $("about").textContent = "For a complaint, an audit or your own files. Anyone who opens this link sees the same facts.";
  $("content").hidden = false;
}

try {
  const loanId = BigInt(location.hash.slice(1) || "missing");
  const { readProof } = await import("./session.js");
  const proof = await readProof(loanId);
  show(String(loanId), proof, await audit(proof));
} catch (error) {
  console.error(error);
  $("about").textContent = "We could not read this loan. Check the link and your connection, then load the page again.";
}
$("print").addEventListener("click", () => print());
