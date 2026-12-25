// Deploys the contract to testnet and records where it is.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Address, Operation } from "@stellar/stellar-sdk";
import { assertTestnet, contractLink, fundedKeypair, sendOperations, server, txLink } from "./stellar.mjs";

const WASM = new URL("../target/wasm32v1-none/release/khula.wasm", import.meta.url);

await assertTestnet();
const wasm = await readFile(WASM);
const wasmHash = createHash("sha256").update(wasm).digest();

// The contract has no admin, so this key has no power after the deployment.
const deployer = await fundedKeypair();
const upload = await sendOperations(deployer, [Operation.uploadContractWasm({ wasm })]);
const create = await sendOperations(deployer, [
  Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash }),
]);
const contractId = Address.fromScVal(create.value).toString();

const onChain = createHash("sha256").update(await server.getContractWasmByContractId(contractId)).digest("hex");
if (onChain !== wasmHash.toString("hex")) throw new Error("The deployed code is not the local build");

const record = { network: "testnet", contractId, wasmHash: onChain, uploadTx: upload.hash, createTx: create.hash };
await writeFile(new URL("../testnet.json", import.meta.url), `${JSON.stringify(record, null, 2)}\n`);
console.log(`Contract  ${contractLink(contractId)}\nWasm hash ${onChain}\nCreated   ${txLink(create.hash)}`);
