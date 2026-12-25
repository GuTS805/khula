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
| Smart contract | Written and tested locally |
| Testnet deployment | Not done |
| Phone page, lender page, demo | Not done |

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

You need [Rust](https://rustup.rs) 1.91 or newer.

```bash
cargo test
```

To build the contract, you also need the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30 or newer:

```bash
rustup target add wasm32v1-none
stellar contract build
```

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
