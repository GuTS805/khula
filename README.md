# Khula

**You paid, so your phone opens. If it opens late, you get paid.**

*Khula* means "open" in Hindi. It is a Stellar smart contract for phones bought
on instalments, where the lender may lock the phone if payments stop.

- **For borrowers:** proof of when you paid, and automatic compensation if the
  lender is slow to unlock.
- **For lenders:** a public record that locks and unlocks followed the agreed rules.

## Status

Work in progress for Stellar Hacks: Full Orbit. Not audited.

| Part | State |
|---|---|
| Smart contract | Done, with tests |
| Testnet deployment | Done |
| Command-line demo on testnet | Done |
| Phone page, lender page | Not done |

## On testnet

Contract: [`CBIM7L4GACGSAQDQJBUKNX3KNCWECUVV57VVF4MRBOOIFKIDH6HG7HDB`](https://stellar.expert/explorer/testnet/contract/CBIM7L4GACGSAQDQJBUKNX3KNCWECUVV57VVF4MRBOOIFKIDH6HG7HDB)

| Case | What happened | Transaction |
|---|---|---|
| Unlock in time | Phone open, no compensation | [unlock](https://stellar.expert/explorer/testnet/tx/345d1b45172409c7c48906c7e17714fbbc636e57107f608ac0b851a4d8569360) |
| Late unlock | 3 test dollars went from the bond to the borrower | [unlock](https://stellar.expert/explorer/testnet/tx/5859691c326a009e94a7c1b5f34bf00ed815a9f23cfe7dd5df7671a4d3014bc2) |
| Lock before 30 days | Refused, `LockTooEarly` (error 7) | [failed lock](https://stellar.expert/explorer/testnet/tx/26606784126aef12f32626e0293b0b796b6efa8b7e2e920fb6d76ca4bc84037e) |
| Fake unlock code | Refused, `WrongCode` (error 12) | [failed unlock](https://stellar.expert/explorer/testnet/tx/a44dbcdf0c280c90823ed8a14008d2e08874fa1fbc84de5aeb49b5676e06080e) |

Every transaction of that run is in [testnet-run.json](testnet-run.json).

## How it works

1. The lender opens a **fleet** with a fixed lock policy and deposits a **bond**.
   One bond backs every phone in the fleet.
2. The borrower accepts the loan. The phone and the contract store the same
   **tip**, the end of a chain of secret codes that only the lender knows.
3. An instalment is missed. The lender posts a notice. The contract refuses a
   lock that is too early, has no notice, or has too little bond behind it.
4. The borrower pays what is overdue. **The clock starts.**
5. The lender publishes the next code. The contract checks it against the tip
   and stops the clock. The same code opens the phone, without internet.
6. Each started hour past the allowed window is paid to the borrower from the
   bond. If the lender stays silent, anyone can call `claim` and the borrower
   is still paid.

A loan never pays more compensation than the amount lent. A fully paid phone can
never be locked again.

## How to run

**The demo** needs only [Node.js](https://nodejs.org) 22.12 or newer. It creates
fresh test accounts and runs the four cases on Stellar testnet in one to two
minutes. No wallet, keys or real money.

```bash
cd demo
npm ci
npm run demo
```

What is simplified in the demo:

- One script plays both the lender and the borrower. There is no real phone.
- The money is TUSD, a test token the script creates. It has no value.
- In cases 1, 2 and 4 the waiting times before a lock are set to zero, and
  instalments are 10 seconds apart. In case 2 the unlock window is 5 seconds.
  Case 3 uses the full 30 days.
- Wallets normally stop a refused call before it is sent. The demo sends the
  two refused calls anyway, so that the refusal is visible on the ledger.

**The contract tests** need [Rust](https://rustup.rs). The right version is
installed automatically from `rust-toolchain.toml`.

```bash
cargo test
```

**To build the contract**, you also need the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. The SHA-256
of `target/wasm32v1-none/release/khula.wasm` should equal `wasmHash` in
[testnet.json](testnet.json).

```bash
stellar contract build
```

`npm run deploy` in `demo` puts that build on testnet as a new contract and
updates `testnet.json`.

## Limits

- **The phone must cooperate.** The contract cannot stop a lender who locks the
  phone with other software. The phone's own software has to obey only locks
  recorded here.
- **The contract proves the code was published, not that the screen opened.**
- **A wrong tip is not detected.** The phone must check that its tip matches the
  contract before the borrower accepts.
- **Receipts need trust.** For payments outside Stellar, the contract believes
  the payment company key chosen when the fleet was opened.
- **The bond can run out.** Each lock sets aside a fixed number of hours. Beyond
  that, compensation comes from free bond, and any shortfall is recorded as owed.
- **The lender sets the policy.** It cannot change later, but the borrower must
  read it before accepting.

## License

[MIT](LICENSE)
