# Khula

**You paid, so it opens. If it opens late, you get paid.**

**[Play the live demo](https://guts805.github.io/khula/)**: two to three minutes, on Stellar testnet, no wallet needed.
Or [watch the video](https://youtu.be/_oyQh0WHIgY), 96 seconds.

![Khula's start page: a locked phone, a jar of coins and Asha, who has paid and is waiting](docs/home.png)

*Khula* means "open" in Hindi. Phones sold on instalments can be locked from
far away when payments stop. Khula is a Stellar smart contract that puts the
lender's own money behind every such lock.

- **For borrowers:** proof of when you paid, automatic compensation if the
  lender is slow to unlock, and a lender's record to check before you buy.
- **For lenders:** a public record that locks and unlocks followed the agreed rules.
- **For device makers:** a small [device kit](kit) that checks unlock codes
  without internet.

## The rule it puts into code

From **1 January 2027**, lenders in India must open a financed phone within one
hour of payment. If the delay is their fault, they owe the borrower **Rs 250 for
every hour**. The Reserve Bank's text leaves two things to trust: that the lender
records the time honestly, and that it pays. Khula does both in a public contract.

| Reserve Bank's text, paragraphs 100S and 100T | In Khula |
|---|---|
| No restriction before the loan is 30 days past due, and only after notice | `lock` refuses with `LockTooEarly` or `NoticeRequired` |
| Restrictions grow step by step, the full set only after 60 days | `lock_level` says `Limited`, then `Full` |
| Incoming calls, SMS and emergency SOS are never blocked, outgoing calls not before 60 days | `can()` in the [device kit](kit/index.js) |
| Reversed within one hour of payment | The clock starts in `pay`, and only the real code stops it |
| Rs 250 for each hour of delay, at most the amount lent | `comp_per_unit`, paid from the bond, at most `principal` |
| The borrower can see the restrictions at any time | `get_loan` and `lock_level` are public |
| Control ends when the loan is repaid, and the borrower may prepay | A `Closed` loan can never be locked. `pay` takes any number of instalments early |

Not covered: approval of the lock software by the phone's maker, access to work
apps, privacy of the phone's data, a complaints desk, and compensation for a lock
made outside this contract. A lender needs those as well.

The text is RBI/2026-27/230 for non-bank lenders
([text on rbi.org.in](https://rbi.org.in/scripts/NotificationUser.aspx?Mode=0&Id=13672)).
RBI/2026-27/223 says the same for commercial banks, in paragraphs 454S and 454T
([text](https://rbi.org.in/scripts/NotificationUser.aspx?Mode=0&Id=13665)).
This is our reading, not legal advice.

The rule covers phones, tablets and laptops. The contract would work for any device
that can be locked remotely, such as a scooter, but we know of no such rule there.

## Who needs it

**Borrowers who paid and stayed locked.** These are public complaints from buyers in India:

- Locked for 44 days: "Got confirmation mail from them about payment but phone is
  still locked." ([December 2020](https://consumercomplaintscourt.com/paid-my-emi-but-phone-is-still-locked/))
- Locked for four days: "he told I am unlocked but still not unlocked."
  ([February 2021](https://consumercomplaintscourt.com/samsung-finance-plus/))
- Paid by UPI, the money was deducted, the phone stayed locked.
  ([April 2021](https://voxya.com/consumer-complaints/emi-paid-but-mobile-is-locked/118603))

**Lenders who want locks back.** The Reserve Bank stopped remote locks in 2024, and
defaults on phone loans have risen since, The Economic Times found. Phones are half of
all consumer durable loans, of which Rs 22,279 crore were outstanding in September 2025
([Business Standard](https://www.business-standard.com/amp/finance/personal-finance/smartphone-loan-defaults-rise-rbi-remote-locking-devices-125112800367_1.html)).
The new rule allows locks again, but the lender has to show that it kept to it. One
compliance vendor puts the question like this: "can you produce, timestamp by
timestamp, exactly what your app did and didn't do to a specific borrower's device"
([iTuring](https://ituring.ai/rbi-device-locking-compliance-software-nbfc-2027/)).

Khula's answer is a **proof sheet** for each loan. It reads the loan's events from the
ledger, does the contract's sums again by itself, and says where the lender kept the
rules and where not. A borrower can attach it to a complaint, a lender to an audit:

![A proof sheet: five rules kept, one broken because the phone opened late, and each step with its time and transaction](docs/sheet.png)

A lender keeps its own lock software and loan system. Once a loan is registered, a
lock takes four calls: `post_notice`,
`lock`, `pay_with_receipt` when its payment company confirms a payment, and `unlock`.

We have not interviewed borrowers or lenders. This section rests on public sources,
read on 28 December 2026. We have not checked the complaints, and all three are older
than the 2024 stop.

## Status

Built for Stellar Hacks: Full Orbit. On testnet, not audited. To check our claims in
a few minutes, see [AGENTS.md](AGENTS.md).

| Part | State |
|---|---|
| Smart contract, with the lender record | Done, with tests, on testnet |
| Device kit | Done, with tests |
| Web demo: a playable story with a phone or a scooter, a real phone that follows it, a proof sheet, and the lender's record | Done, [live](https://guts805.github.io/khula/) |
| Command-line demo | Done |
| Real device, real UPI payments, real lender | Not done |

## On testnet

Contract: [`CDO5ZB5CYOO3R4FL44VAOTZLWKMXOS5ACYQTSS3QLFNOORASB7ZXH4QJ`](https://stellar.expert/explorer/testnet/contract/CDO5ZB5CYOO3R4FL44VAOTZLWKMXOS5ACYQTSS3QLFNOORASB7ZXH4QJ)

| Case | What happened | Transaction |
|---|---|---|
| Unlock in time | Device open, no compensation | [unlock](https://stellar.expert/explorer/testnet/tx/5d117159ec906ec5811c6eaf29e827930feb1c8e154bd784af25e09ac2360f8a) |
| Late unlock | 3 test dollars went from the bond to the borrower | [unlock](https://stellar.expert/explorer/testnet/tx/e41a033e76a1f3c20777659f095ec7070398ce861048114c2c26152000d9e10f) |
| Lock before 30 days | Refused, `LockTooEarly` (error 7) | [failed lock](https://stellar.expert/explorer/testnet/tx/7e68a38d1dda1d4e485136cf382573791d1842036e398ef0741eb483df166538) |
| Fake unlock code | Refused, `WrongCode` (error 12) | [failed unlock](https://stellar.expert/explorer/testnet/tx/846a2c308130fad97799b6e60b95c6bc4ad4af4ff9bd006601a61b37e61e2128) |

Every transaction of that run is in [testnet-run.json](testnet-run.json).

## How it works

1. The lender opens a **fleet** with a fixed lock policy and deposits a **bond**.
   One bond backs every device in the fleet.
2. The borrower accepts the loan. The device and the contract store the same
   **tip**, the end of a chain of secret codes that only the lender knows.
3. An instalment is missed. The lender posts a notice. The contract refuses a
   lock that is too early, has no notice, or has too little bond behind it.
4. The lock is limited at first and may become full after 60 days. The borrower
   pays what is overdue. The lock eases at once and **the clock starts.**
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
| ![Asha's phone is locked, but calls still work until 60 days have passed](docs/locked.png) | ![The lender is late and Asha has earned 3 dollars](docs/late.png) | ![The phone is open and Asha got 3 dollars from the jar](docs/open.png) |

**Use a real phone.** During the story, choose *Use your own phone as Asha's
phone* and scan the QR code. A page on your phone then runs the device kit and
asks the contract through its own connection. It locks, eases and opens with the
story, and shows which functions stay on:

![A phone running the page: locked, with SOS, calls and SMS still on and games off](docs/phone.png)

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
| State archival | Every write to a fleet, loan or record keeps it live for 120 more days once fewer than 30 are left. The rent for the contract's code is paid only by calls that a lender signs, never by a borrower's payment | `save`, `pay_code_rent` |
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
| `create_fleet`, once per lender policy | 0.1153 |
| `offer_loan` | 0.1360 |
| `accept_loan` | 0.0004 |
| `post_notice` | 0.0018 |
| `lock`, a lender's first | 0.0515 |
| `pay` | 0.0013 |
| `unlock`, on time | 0.0007 |
| `unlock`, late, with a payout | 0.0013 |

The larger fees belong to calls that create a new storage entry. One loan from
offer to unlock cost 0.19 XLM.

Keeping the contract's code on the ledger costs extra, and all lenders share it.
The first call after a deployment paid about 26.6 XLM for 120 days, measured on the
build before this one. After that, the first lender's call of a day adds one day.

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
| `audit.js`, `proof.js` | The proof sheet. `audit.js` does the checks, and is pure and tested |
| `phone.js` | The page for a real phone that plays Asha's phone |
| `main.js`, `art.js`, `style.css` | The story's page and its drawings |

To run the four cases above without a browser, in one to two minutes:

```bash
npm run demo
```

To check the deployed code and every transaction of the saved run, without sending
anything:

```bash
npm run verify
```

What is simplified:

- Asha is made up. The phone and the scooter are drawings on a page, and on your
  own phone only a web page changes. They use the real device kit.
- The money is TUSD, a test token each run creates. It has no value.
- UPI payments are simulated: the page holds a made-up payment company's key and
  signs the receipt. The contract does check that signature.
- The web demo's jar is the bond, and its dollars are TUSD. It is filled from the
  lender's second account, which saves a wait. SMS is simulated.
- The web demo runs on a fast clock: before a lock 15 seconds stand for 30 days,
  during a lock 30 seconds do, and after a payment 20 seconds stand for 1 hour. In the command-line demo, cases 1, 2 and 4 skip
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
put 252 small bugs into `lib.rs`, one at a time. 9 did not compile and the tests
caught 242. The one left, `new_units >= 0` in `settle`, only adds zero to the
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
- **A proof sheet needs recent events.** The public test server keeps them for about
  a week. For older loans the sheet shows only the current state. A real service
  would store the events, or read them from an archive.
- **The contract proves the code was published, not that the screen opened.**
- **It does not ask whose fault a delay is.** The Reserve Bank's rule pays only for
  delays the lender causes. Khula pays for every late hour, so a network failure
  costs the lender too.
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
