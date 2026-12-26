# Khula

**You paid, so it opens. If it opens late, you get paid.**

**[Play the live demo](https://guts805.github.io/khula/)**: two to three minutes, on Stellar testnet, no wallet needed.

![Khula's start page: a locked phone, a jar of coins and Asha, who has paid and is waiting](docs/home.png)

*Khula* means "open" in Hindi. Phones sold on instalments can be locked from
far away when payments stop. Khula is a Stellar smart contract that puts the
lender's own money behind every such lock.

- **For borrowers:** proof of when you paid, automatic compensation if the
  lender is slow to unlock, and a lender's record to check before you buy.
- **For lenders:** a public record that locks and unlocks followed the agreed rules.
- **For device makers:** a small [device kit](kit) that checks unlock codes
  without internet.

Phones come first. In India, new Reserve Bank rules on locking financed mobile
devices apply from 1 January 2027
([press release](https://cms.patrika.com/wp-content/uploads/2026/08/rbi-loan.pdf)).
Nothing in the contract is specific to phones, so other devices that can be
locked remotely, such as scooters or laptops, are a possible later market. We
know of no similar rule for them.

## Status

Work in progress for Stellar Hacks: Full Orbit. Not audited.

| Part | State |
|---|---|
| Smart contract, with the lender record | Done, with tests, on testnet |
| Device kit | Done, with tests |
| Web demo: a playable story with a phone or a scooter, and the lender's record | Done, runs locally |
| Command-line demo | Done |
| Real device, real UPI payments, real lender | Not done |

## On testnet

Contract: [`CBXVL6F67EMHRVKREOJHN5JXZKEJRI5J4IKVVD62GATTMPJ4NAOOBCUM`](https://stellar.expert/explorer/testnet/contract/CBXVL6F67EMHRVKREOJHN5JXZKEJRI5J4IKVVD62GATTMPJ4NAOOBCUM)

| Case | What happened | Transaction |
|---|---|---|
| Unlock in time | Device open, no compensation | [unlock](https://stellar.expert/explorer/testnet/tx/1992d7b169e2bd4693a4d7362c52627770ce80d1cecc19289196235ce0b63580) |
| Late unlock | 3 test dollars went from the bond to the borrower | [unlock](https://stellar.expert/explorer/testnet/tx/82de82ad93b6aee2605241673a170d0ced6eddb95488a9b27faa713e61f18bda) |
| Lock before 30 days | Refused, `LockTooEarly` (error 7) | [failed lock](https://stellar.expert/explorer/testnet/tx/0f70cbc9ff823cc8ab3d33f7c770adec74273a87997521001d7f44bc0b43569b) |
| Fake unlock code | Refused, `WrongCode` (error 12) | [failed unlock](https://stellar.expert/explorer/testnet/tx/aa22bcf3ce99617a4153683475e1374eb72e5664bcf67db6f57b106b9db41c7e) |

Every transaction of that run is in [testnet-run.json](testnet-run.json).

## How it works

1. The lender opens a **fleet** with a fixed lock policy and deposits a **bond**.
   One bond backs every device in the fleet.
2. The borrower accepts the loan. The device and the contract store the same
   **tip**, the end of a chain of secret codes that only the lender knows.
3. An instalment is missed. The lender posts a notice. The contract refuses a
   lock that is too early, has no notice, or has too little bond behind it.
4. The borrower pays what is overdue. **The clock starts.**
5. The lender publishes the next code. The contract checks it against the tip
   and stops the clock. The same code opens the device, even without internet.
6. Each started late unit (an hour, say) past the allowed window is paid to the
   borrower from the bond. If the lender stays silent, anyone can call `claim`
   and the borrower is still paid.
7. Every lock, on-time unlock, late unlock and payout is added to the lender's
   **record** in the contract, which anyone can read with `get_record`.

The web demo tells this as a story. Asha's phone is locked, she pays, the lender
is late, and the bond, shown as a jar, pays her:

| Locked | Paid, and the lender is late | Open, and compensated |
|---|---|---|
| ![Asha's phone is locked until she pays 40 dollars](docs/locked.png) | ![The lender is late and Asha has earned 3 dollars](docs/late.png) | ![The phone is open and Asha got 3 dollars from the jar](docs/open.png) |

A loan never pays more compensation than the amount lent. A fully paid device
can never be locked again.

## Built for Stellar

```mermaid
stateDiagram-v2
    [*] --> Offered: offer_loan (lender)
    Offered --> Active: accept_loan (borrower)
    Active --> Active: pay, post_notice
    Active --> Locked: lock, only if overdue, noticed and backed by the bond
    Locked --> UnlockPending: pay, the clock starts
    UnlockPending --> UnlockPending: claim, the bond pays for late time
    UnlockPending --> Active: unlock with the real code
    UnlockPending --> Closed: unlock, fully paid
    Locked --> Active: unlock without payment
    Active --> Closed: last instalment paid
    Closed --> [*]
```

| Stellar feature | How Khula uses it | Where |
|---|---|---|
| Ledger time | Due dates, notice and late time use the ledger's clock, not one that the lender or borrower controls | `lock`, `apply_payment`, `late_units` |
| Host cryptography | SHA-256 checks unlock codes, ed25519 checks payment receipts, without a crypto library in the contract | `unlock`, `pay_with_receipt` |
| `require_auth` | The lender signs offers and locks, the borrower signs the acceptance. `claim` needs nobody's permission, and its money can only go to the borrower | every state change |
| Stellar Asset Contract | The bond is any Stellar asset, so the same code can hold a regulated stablecoin | `deposit_bond`, `pay` |
| Frozen accounts | An issuer can freeze a trustline. `try_transfer` sets the money aside instead of failing, so a frozen account cannot block an unlock | `settle` |
| Storage footprints | A transaction names the storage it touches before it runs. IDs are picked by the caller, because a shared counter made parallel calls fail | `create_fleet`, `offer_loan` |
| State archival | Every write to a fleet, loan or record keeps it live for 120 more days once fewer than 30 are left | `save` |
| Typed events and errors | Each step has its own event, and each refusal its own error number | [types.rs](contracts/khula/src/types.rs) |

The **Proof** panel of the web demo shows this at work. It lists every contract
call with what the contract checked, its fee and its transaction:

![The proof panel: eight transactions and one refused call, each with its contract function](docs/proof.png)

There is no admin and no upgrade function. Nobody, including us, can change the
rules of a running loan or move the bond in another way.

### What it costs

Fees charged on testnet in cases 1 and 2 of the saved run:

| Call | Fee in XLM |
|---|---|
| `create_fleet`, once per lender policy | 0.1100 |
| `offer_loan` | 0.1360 |
| `accept_loan` | 0.0004 |
| `post_notice` | 0.0018 |
| `lock`, a lender's first | 0.0515 |
| `pay` | 0.0013 |
| `unlock`, on time | 0.0007 |
| `unlock`, late, with a payout | 0.0013 |

The larger fees belong to calls that create a new storage entry. One loan from
offer to unlock cost 0.19 XLM.

## How to run

To try it without installing anything, open the
[live demo](https://guts805.github.io/khula/). To run it yourself, you need
[Node.js](https://nodejs.org) 22.12 or newer. No wallet, keys or real money.

```bash
cd demo
npm ci
npm start
```

This opens the web demo, a story of two to three minutes. Pick a phone or a
scooter, then play both sides: Asha, who buys it, and her lender. Each scene has
one main button. The transactions are real, on testnet, and are listed under
**Proof**.

The demo's parts, in [demo/web](demo/web):

| File | Job |
|---|---|
| `story.js` | Turns the state of the contract into one scene. Pure, so it is tested without a network |
| `rules.js` | The deal's numbers and what they mean at a given time |
| `session.js` | All talk with Stellar. Loaded, with the large SDK, only when someone plays or looks up a lender |
| `main.js`, `art.js`, `style.css` | The page and its drawings |

To run the four cases above without a browser, in one to two minutes:

```bash
npm run demo
```

What is simplified:

- Asha is made up. The phone and the scooter are drawings on a page. They use the real device kit.
- The money is TUSD, a test token each run creates. It has no value.
- UPI payments are simulated: the page holds a made-up payment company's key and
  signs the receipt. The contract does check that signature.
- The web demo's jar is the bond, and its dollars are TUSD. SMS is simulated.
- The web demo runs on a fast clock: before a lock 15 seconds stand for 30 days,
  after a payment 20 seconds stand for 1 hour. In the command-line demo, cases 1, 2 and 4 skip
  the waits before a lock, and case 3 uses the full 30 days.
- Test keys live in memory and are gone when you close the page.
- Wallets normally stop a refused call before it is sent, and so does the web
  demo. The command-line demo sends its two refused calls anyway, so that the
  refusal is visible on the ledger.

### Tests

```bash
cargo test                 # contract, needs Rust (rustup picks the version)
cd kit && npm test         # device kit
cd demo && npm test        # demo helpers
```

The contract tests were tested too. [cargo-mutants](https://mutants.rs) 27.1.0
put 239 small bugs into `lib.rs`, one at a time. 8 did not compile and the tests
caught 230. The one left, `new_units >= 0` in `settle`, only adds zero to the
record.

To build the contract, you also need the
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0. The SHA-256
of `target/wasm32v1-none/release/khula.wasm` should equal `wasmHash` in
[testnet.json](testnet.json).

```bash
stellar contract build
```

`npm run deploy` in `demo` puts that build on testnet as a new contract and
updates `testnet.json`.

## Limits

- **The device must cooperate.** The contract cannot stop a lender who locks the
  device with other software. The device's own software has to obey only locks
  recorded here.
- **The contract proves the code was published, not that the screen opened.**
- **A wrong tip is not detected.** The device must check that its tip matches the
  contract before the borrower accepts.
- **Receipts need trust.** For payments outside Stellar, the contract believes
  the payment company key chosen when the fleet was opened.
- **The bond can run out.** Each lock sets aside a fixed number of late units. Beyond
  that, compensation comes from free bond, and any shortfall is recorded as owed.
- **A record can be gamed.** A lender can start again with a new address, or
  lend to itself to collect on-time unlocks. A real service would have to tie
  each address to a known lender.
- **An unlock can need a second try.** If a late unit starts in the seconds
  between preparing and running a transaction, it fails without any effect and
  must be sent again. The demo does this by itself.
- **The lender sets the policy.** It cannot change later, but the borrower must
  read it before accepting.

## License

[MIT](LICENSE)
