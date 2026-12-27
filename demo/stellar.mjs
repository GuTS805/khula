// Small helpers around the Stellar SDK. Testnet only: keys are created in
// memory for each run and are never saved or printed.
import {
  Account,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  contract,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { whenBusyRetry } from "./retry.mjs";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;

class PatientServer extends rpc.Server {}
for (const name of [
  "getEvents",
  "getLatestLedger",
  "getLedgerEntries",
  "getTransaction",
  "sendTransaction",
  "simulateTransaction",
]) {
  PatientServer.prototype[name] = function (...args) {
    return whenBusyRetry(() => rpc.Server.prototype[name].apply(this, args));
  };
}
export const server = new PatientServer(RPC_URL);

export const txLink = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const contractLink = (id) => `https://stellar.expert/explorer/testnet/contract/${id}`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function assertTestnet() {
  const { passphrase } = await server.getNetwork();
  if (passphrase !== PASSPHRASE) throw new Error(`Not Stellar testnet: ${passphrase}`);
}

/** Sends a signed transaction and waits until it is final. */
async function submit(tx) {
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") {
    throw new Error(`Transaction ${sent.hash} was not accepted: ${sent.status}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 80, sleepStrategy: () => 500 });
  if (final.status === "NOT_FOUND") throw new Error(`Transaction ${sent.hash} did not finish`);
  return { hash: sent.hash, final };
}

/** Builds, signs and sends classic or contract operations. Must succeed. */
export async function sendOperations(source, operations, extraSigners = []) {
  const builder = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  });
  for (const operation of operations) builder.addOperation(operation);
  let tx = builder.setTimeout(60).build();
  if (operations.some((op) => op.body.type === "invokeHostFunction")) {
    tx = await server.prepareTransaction(tx);
  }
  tx.sign(source, ...extraSigners);
  const { hash, final } = await submit(tx);
  if (final.status !== "SUCCESS") throw new Error(`Transaction failed: ${txLink(hash)}`);
  return { hash, value: final.returnValue };
}

/** A new account, funded with free test XLM. */
export async function fundedKeypair() {
  const keypair = Keypair.random();
  await server.fundAddress(keypair.publicKey());
  return keypair;
}

/** Creates `count` accounts that each hold `amount` of a new test dollar. */
export async function createHolders(count, amount) {
  const issuer = await fundedKeypair();
  const asset = new Asset("TUSD", issuer.publicKey());
  const holders = Array.from({ length: count }, () => Keypair.random());
  const operations = holders.flatMap((holder) => {
    const destination = holder.publicKey();
    return [
      Operation.createAccount({ destination, startingBalance: "100" }),
      Operation.changeTrust({ asset, source: destination }),
      Operation.payment({ destination, asset, amount }),
    ];
  });
  await sendOperations(issuer, operations, holders);
  return { issuer, holders, asset, token: asset.contractId(PASSPHRASE) };
}

/** Lets contracts use the test dollar. Its address is known before this runs. */
export const deployToken = (issuer, asset) =>
  sendOperations(issuer, [Operation.createStellarAssetContract({ asset })]);

export async function createTestMoney(count, amount) {
  const money = await createHolders(count, amount);
  await deployToken(money.issuer, money.asset);
  return money;
}

/** Loads a contract for reading. */
export const loadContract = (contractId) =>
  contract.Client.from({ contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, server });

/** Khula, called by one account. */
export function clientFor(base, keypair) {
  return new contract.Client(base.spec, {
    contractId: base.options.contractId,
    rpcUrl: RPC_URL,
    server,
    networkPassphrase: PASSPHRASE,
    publicKey: keypair.publicKey(),
    ...contract.basicNodeSigner(keypair, PASSPHRASE),
  });
}

/** The contract said no. `code` is its error number. */
export class Refused extends Error {
  constructor(method, code) {
    super(`${method} was refused: Error(Contract, #${code})`);
    this.code = code;
  }
}

function throwIfRefused(method, message) {
  const code = /Error\(Contract, #(\d+)\)/.exec(message ?? "")?.[1];
  if (code) throw new Refused(method, Number(code));
}

/**
 * Calls a method that must succeed. Throws `Refused` if the contract says no.
 *
 * A transaction names the storage it will touch before it runs. If a late unit
 * starts in the seconds in between, an unlock suddenly has to pay, and fails
 * because it did not name the token balances. A failed transaction changes
 * nothing, so it is built afresh and sent again.
 */
export async function call(client, method, args, attempts = 3) {
  let assembled;
  try {
    assembled = await client[method](args);
  } catch (error) {
    throwIfRefused(method, error.message);
    throw error;
  }
  if (rpc.Api.isSimulationError(assembled.simulation)) {
    throwIfRefused(method, assembled.simulation.error);
    throw new Error(`${method} failed: ${assembled.simulation.error}`);
  }
  // The SDK's own signAndSend waits longer after each look, so it can notice a
  // finished transaction seconds late. `submit` looks twice a second.
  await assembled.sign();
  const { hash, final } = await submit(assembled.signed);
  if (final.status === "FAILED" && attempts > 1) return call(client, method, args, attempts - 1);
  if (final.status !== "SUCCESS") throw new Error(`${method} failed: ${txLink(hash)}`);
  return { hash, fee: BigInt(final.resultXdr.feeCharged) };
}

/** Reads a view without sending a transaction. */
export async function read(client, method, args) {
  const { result } = await client[method](args);
  return result?.unwrap ? result.unwrap() : result;
}

/**
 * Calls a method that the contract must refuse with `errorCode`, and records
 * the refusal on the ledger.
 *
 * Wallets stop at the simulation, so a refused call normally leaves no trace.
 * Here the transaction is built by hand and sent anyway, so that anyone can
 * look up the failure.
 */
export async function callRefused(base, keypair, method, args, errorCode, { fleetId, loanId }) {
  const contractId = base.options.contractId;
  const khula = new Contract(contractId);
  const scArgs = base.spec.funcArgsToScVals(method, args);
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: khula.address().toScAddress(),
        functionName: method,
        args: scArgs,
      }),
    ),
    subInvocations: [],
  });
  const auth = [
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: invocation,
    }),
  ];
  const build = (account, fee, data) => {
    const builder = new TransactionBuilder(account, { fee, networkPassphrase: PASSPHRASE });
    builder.addOperation(
      Operation.invokeContractFunction({ contract: contractId, function: method, args: scArgs, auth }),
    );
    if (data) builder.setSorobanData(data);
    return builder.setTimeout(60).build();
  };

  const account = await server.getAccount(keypair.publicKey());
  const simulation = await server.simulateTransaction(
    build(new Account(account.accountId(), account.sequenceNumber()), BASE_FEE),
  );
  const expected = `Error(Contract, #${errorCode})`;
  if (!rpc.Api.isSimulationError(simulation) || !simulation.error.includes(expected)) {
    throw new Error(`${method} should be refused with ${expected}: ${simulation.error ?? "it was allowed"}`);
  }

  const instance = await server.getContractInstance(contractId);
  const stored = (name, id) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: khula.address().toScAddress(),
        key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), nativeToScVal(id, { type: "u64" })]),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
  const data = new SorobanDataBuilder()
    .setReadOnly([
      khula.getFootprint(),
      xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: instance.executable.wasmHash }),
      ),
      stored("Loan", loanId),
      stored("Fleet", fleetId),
    ])
    .setResources(20_000_000, 60_000, 0)
    .setResourceFee(5_000_000)
    .build();
  const tx = build(account, "5000100", data);
  tx.sign(keypair);
  const { hash, final } = await submit(tx);
  if (final.status !== "FAILED") throw new Error(`${method} was not refused: ${txLink(hash)}`);
  return { hash };
}

const LEDGERS_PER_PAGE = 10_000;

/**
 * Everything the contract said about a loan since `since` (in seconds), oldest
 * first. The server keeps about a week, so the start of an old loan is missing.
 */
export async function loanEvents(contractId, loanId, since) {
  const [{ sequence, closeTime }, { oldestLedger }] = await Promise.all([server.getLatestLedger(), server.getHealth()]);
  // A ledger never takes less than about 4 seconds, so this starts early enough.
  const back = Math.ceil((Number(closeTime) - since) / 4);
  const first = Math.max(oldestLedger + 100, sequence - back);
  const filters = [{ type: "contract", contractIds: [contractId], topics: [["*", nativeToScVal(loanId, { type: "u64" }).toXDR("base64")]] }];
  const pages = [];
  for (let startLedger = first; startLedger <= sequence; startLedger += LEDGERS_PER_PAGE) {
    const endLedger = Math.min(startLedger + LEDGERS_PER_PAGE, sequence + 1);
    pages.push(server.getEvents({ startLedger, endLedger, filters, limit: 1000 }));
  }
  return (await Promise.all(pages)).flatMap(({ events }) =>
    events.map(({ topic, value, txHash, ledgerClosedAt }) => ({
      name: scValToNative(topic[0]),
      data: scValToNative(value),
      at: Date.parse(ledgerClosedAt) / 1000,
      tx: txHash,
    })),
  );
}

/** Waits until the testnet's own clock has passed `time` (in seconds). */
export async function waitForChainTime(time) {
  for (;;) {
    const { closeTime } = await server.getLatestLedger();
    if (Number(closeTime) > time) return;
    await sleep(1000);
  }
}
