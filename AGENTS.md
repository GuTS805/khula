# Checking Khula

For judges, reviewers and coding agents. Nothing here needs a key, a wallet or a
setting. All of it runs on Stellar testnet.

## In three minutes, nothing to install

1. Open https://guts805.github.io/khula/ and pick **A phone**.
2. As the lender, try to lock the phone at once. The contract refuses.
3. Choose **Use your own phone as Asha's phone** and scan the code. Your phone now
   follows the contract by itself.
4. After the lock, pay as Asha, then keep her waiting. The jar pays her.
5. At the end, open **Get the proof sheet for this loan**. It checks the lender from
   the ledger alone.
6. Open **Proof** below the story. Each step links to its transaction.

No time to play? [The video](https://youtu.be/_oyQh0WHIgY) shows the same story in 96 seconds.

## In a clone

Needs Node.js 22.12 or newer.

```bash
cd demo
npm ci
npm run verify   # seconds. Compares testnet with this repository, sends nothing
npm run demo     # one to two minutes. Runs four cases with new transactions
npm start        # the web demo on your computer
```

`verify` and `demo` print PASS or FAIL for each check and exit with 1 if one fails.

## The code

| Claim | Where |
|---|---|
| Early, unannounced and unbacked locks are refused | `lock` in [lib.rs](contracts/khula/src/lib.rs) |
| Only the real code stops the clock | `unlock`, `hash_code` |
| Late time is paid from the bond, even if the lender is silent | `settle`, `claim` |
| A phone opens without internet | `enter` in [the device kit](kit/index.js) |
| A loan can be checked without trusting us | `audit` in [audit.js](demo/web/audit.js) |
| Nobody can change a running loan | There is no admin and no upgrade function |

Tests: `cargo test` for the contract, `npm test` in `kit` and in `demo`.

The deployed contract is `CDO5ZB5CYOO3R4FL44VAOTZLWKMXOS5ACYQTSS3QLFNOORASB7ZXH4QJ`.
`stellar contract build` (CLI 30.1.0) gives the same bytes. CI fails if it does not.

## What is not real

The phone is a drawing or a web page that runs the real device kit. UPI, SMS and the money are
simulated. No lender uses Khula, and it has not been audited. See **Limits** in the
[README](README.md#limits).
