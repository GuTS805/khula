use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Fleet(u64),
    Loan(u64),
    Record(Address),
}

/// Lock rules of a fleet, in seconds and token units. Fixed at creation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// How long an instalment must be overdue before a lock.
    pub lock_after: u64,
    /// How long it must be overdue before the limited lock may become a full one.
    pub full_after: u64,
    /// How long before a lock the notice must have been posted.
    pub notice_period: u64,
    /// How long the lender has to unlock once the borrower has paid.
    pub unlock_window: u64,
    /// Length of one late unit after that window, for example an hour.
    pub late_unit: u64,
    /// Compensation for each started late unit.
    pub comp_per_unit: i128,
    /// Late units set aside from the bond for each locked device.
    pub reserve_units: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Fleet {
    pub lender: Address,
    pub token: Address,
    pub policy: Policy,
    /// Key of the payment company that signs receipts for off-chain payments.
    pub receipt_signer: Option<BytesN<32>>,
    /// Bond money held here, including `reserved`.
    pub bond: i128,
    /// Part of the bond set aside for devices that are locked now.
    pub reserved: i128,
    /// Compensation the bond could not cover yet.
    pub owed: i128,
    /// Devices whose borrower has paid but which are still locked.
    pub pending: u32,
    /// Instalments waiting for the lender to collect.
    pub collected: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// Amount lent. Also the most compensation this loan can ever pay.
    pub principal: i128,
    pub installment: i128,
    pub count: u32,
    /// Seconds between instalments.
    pub period: u64,
    /// End of the device's code chain. The device shows the same value.
    pub tip: BytesN<16>,
    /// Codes in the chain, one for each lock.
    pub codes: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Offered = 0,
    Active = 1,
    /// Locked, and instalments are still overdue.
    Locked = 2,
    /// The borrower has paid. The clock runs until the lender unlocks.
    UnlockPending = 3,
    /// Fully paid. This device can never be locked again.
    Closed = 4,
}

/// How much of a device the lender may restrict right now.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum LockLevel {
    Open = 0,
    /// Some functions are off. A phone can still call, for example.
    Limited = 1,
    /// Everything is off, except what must always work.
    Full = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Loan {
    pub fleet_id: u64,
    pub borrower: Address,
    pub terms: Terms,
    pub status: Status,
    pub start: u64,
    pub paid: u32,
    /// Hash that the next unlock code must match.
    pub tip: BytesN<16>,
    pub codes_left: u32,
    pub notice_at: Option<u64>,
    pub locked_at: u64,
    pub cured_at: u64,
    /// Late units of the current lock already turned into compensation.
    pub units_credited: u64,
    /// This loan's share of `Fleet::reserved`.
    pub reserve: i128,
    /// Compensation earned over the life of the loan.
    pub comp_total: i128,
    /// Earned, but the bond could not cover it yet.
    pub owed: i128,
    /// Funded, but the borrower's account could not receive it yet.
    pub credit: i128,
}

/// A lender's public history. Only locks where the borrower paid while locked
/// count as on time or late.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Record {
    pub locks: u32,
    /// Unlocked within the allowed window after payment.
    pub on_time: u32,
    /// Unlocked after the window.
    pub late: u32,
    /// Paid up, but still locked now.
    pub waiting: u32,
    pub late_units: u64,
    /// Compensation earned by borrowers, in token units.
    pub compensation: i128,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    InvalidPolicy = 2,
    InvalidTerms = 3,
    InvalidAmount = 4,
    WrongStatus = 5,
    NotOverdue = 6,
    LockTooEarly = 7,
    NoticeRequired = 8,
    NoticeTooRecent = 9,
    NoticeAlreadyPosted = 10,
    NoCodesLeft = 11,
    WrongCode = 12,
    InsufficientBond = 13,
    BondInUse = 14,
    NothingToClaim = 15,
    NoReceiptSigner = 16,
    CapReached = 17,
    IdTaken = 18,
}

#[contractevent]
pub struct FleetCreated {
    #[topic]
    pub fleet_id: u64,
    pub lender: Address,
}

#[contractevent]
pub struct BondDeposited {
    #[topic]
    pub fleet_id: u64,
    pub amount: i128,
}

#[contractevent]
pub struct BondWithdrawn {
    #[topic]
    pub fleet_id: u64,
    pub amount: i128,
}

#[contractevent]
pub struct LoanOffered {
    #[topic]
    pub loan_id: u64,
    pub fleet_id: u64,
    pub borrower: Address,
}

#[contractevent]
pub struct LoanAccepted {
    #[topic]
    pub loan_id: u64,
    pub start: u64,
}

#[contractevent]
pub struct NoticePosted {
    #[topic]
    pub loan_id: u64,
    pub at: u64,
}

#[contractevent]
pub struct DeviceLocked {
    #[topic]
    pub loan_id: u64,
    pub at: u64,
}

#[contractevent]
pub struct PaymentRecorded {
    #[topic]
    pub loan_id: u64,
    pub count: u32,
    pub paid: u32,
    /// True when nothing is overdue any more.
    pub cured: bool,
    pub at: u64,
}

#[contractevent]
pub struct DeviceUnlocked {
    #[topic]
    pub loan_id: u64,
    pub code: BytesN<16>,
    pub at: u64,
}

#[contractevent]
pub struct CompensationPaid {
    #[topic]
    pub loan_id: u64,
    pub borrower: Address,
    pub amount: i128,
}
