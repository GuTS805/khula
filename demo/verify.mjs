// Checks this repository's claims against Stellar testnet. Sends nothing.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { assertTestnet, server } from "./stellar.mjs";

const HORIZON = "https://horizon-testnet.stellar.org";
const readJson = async (name) => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

let failed = 0;
function report(ok, text) {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${text}`);
}

/** Whether a transaction succeeded, from Horizon, which keeps older ones than the RPC. */
async function succeeded(hash) {
  const response = await fetch(`${HORIZON}/transactions/${hash}`);
  if (!response.ok) throw new Error(`Transaction ${hash} was not found: ${response.status}`);
  return (await response.json()).successful;
}

await assertTestnet();
const [deployment, run] = await Promise.all([readJson("testnet.json"), readJson("testnet-run.json")]);
const onChain = sha256(await server.getContractWasmByContractId(deployment.contractId));
report(onChain === deployment.wasmHash, `The contract on testnet has the published code, ${onChain.slice(0, 16)}...`);
report(run.contractId === deployment.contractId, "The saved run used this contract");

const local = await readFile(new URL("../target/wasm32v1-none/release/khula.wasm", import.meta.url)).catch(() => null);
if (local) report(sha256(local) === onChain, "Your own build is the same code, byte for byte");
else console.log("SKIP  No local build. Run `stellar contract build` to compare your own");

for (const { case: title, result, steps } of run.cases) {
  const outcomes = await Promise.all(steps.map(async ({ tx, refused = false }) => (await succeeded(tx)) === !refused));
  const refusals = steps.filter((step) => step.refused).length;
  report(outcomes.every(Boolean), `${title}. ${steps.length} transactions on the ledger, ${refusals} refused. ${result}`);
}
if (failed) process.exitCode = 1;
