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
  xdr,
} from "@stellar/stellar-sdk";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);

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
  const final = await server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1000 });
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
export async function createTestMoney(count, amount) {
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
  await sendOperations(issuer, [Operation.createStellarAssetContract({ asset })]);
  return { holders, asset, token: asset.contractId(PASSPHRASE) };
}

/** Khula, called by one account. */
export function clientFor(base, keypair) {
  return new contract.Client(base.spec, {
    contractId: base.options.contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    publicKey: keypair.publicKey(),
    ...contract.basicNodeSigner(keypair, PASSPHRASE),
  });
}

/** Calls a method that must succeed. */
export async function call(client, method, args) {
  const assembled = await client[method](args);
  const sent = await assembled.signAndSend();
  const final = sent.getTransactionResponse;
  if (final?.status !== "SUCCESS") {
    throw new Error(`${method} failed: ${txLink(sent.sendTransactionResponse?.hash)}`);
  }
  const result = sent.result;
  return {
    hash: sent.sendTransactionResponse.hash,
    value: result?.unwrap ? result.unwrap() : result,
  };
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

/** Waits until the testnet's own clock has passed `time` (in seconds). */
export async function waitForChainTime(time) {
  for (;;) {
    const { closeTime } = await server.getLatestLedger();
    if (Number(closeTime) > time) return;
    await sleep(1000);
  }
}
