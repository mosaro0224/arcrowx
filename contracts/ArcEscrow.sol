// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal ERC-20 interface (USDC on Arc Testnet implements this).
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @title ArcEscrow
/// @notice A simple, self-contained USDC escrow for Arc Testnet.
///         One escrow = one payment between one payer and one payee for one deliverable.
///
///         Lifecycle:
///           1. Payer creates an escrow specifying payee, amount, deadline, and
///              (optionally) an arbiter, then funds it by transferring USDC in.
///           2. Either:
///              a) Payer releases funds to payee once satisfied (happy path), or
///              b) Payee returns funds to payer if they can't / won't deliver, or
///              c) Either party raises a dispute, and the arbiter (if one was set)
///                 decides who gets the funds, or
///              d) If the deadline passes with no release/dispute resolution,
///                 the payer can reclaim funds automatically — no arbiter needed,
///                 no funds ever stuck.
///         No oracles, no proxies, no upgradeability — deliberately small surface area.
contract ArcEscrow {
    enum Status {
        Funded,     // 0: USDC locked, waiting for release/dispute/expiry
        Released,   // 1: funds sent to payee
        Refunded,   // 2: funds returned to payer
        Disputed    // 3: awaiting arbiter decision
    }

    struct Escrow {
        address payer;
        address payee;
        address arbiter;     // address(0) means "no arbiter" (deadline-only safety net)
        address token;       // USDC contract address
        uint256 amount;
        uint256 deadline;    // unix timestamp; after this, payer can reclaim if still Funded/Disputed
        string description;  // short human-readable note, e.g. "Logo design milestone 1"
        Status status;
    }

    /// @notice A single message attached to an escrow. Permanent and public once posted —
    ///         there is no edit or delete, by design: this is meant to be a tamper-proof
    ///         record (e.g. for dispute evidence), not a private chat.
    struct Note {
        address author;
        uint256 timestamp;
        string text;
    }

    uint256 public constant MAX_NOTE_LENGTH = 500;

    uint256 public escrowCount;
    mapping(uint256 => Escrow) public escrows;
    mapping(uint256 => Note[]) private escrowNotes;

    event EscrowCreated(
        uint256 indexed id,
        address indexed payer,
        address indexed payee,
        address arbiter,
        address token,
        uint256 amount,
        uint256 deadline,
        string description
    );
    event Released(uint256 indexed id, address indexed to, uint256 amount);
    event Refunded(uint256 indexed id, address indexed to, uint256 amount);
    event Disputed(uint256 indexed id, address indexed raisedBy);
    event Resolved(uint256 indexed id, address indexed arbiter, address indexed winner, uint256 amount);
    event NoteAdded(uint256 indexed id, address indexed author, uint256 noteIndex);

    error NotParticipant();
    error NotPayer();
    error NotPayee();
    error NotArbiter();
    error NoArbiterSet();
    error WrongStatus();
    error DeadlineNotPassed();
    error DeadlineInPast();
    error ZeroAmount();
    error ZeroAddress();
    error TransferFailed();
    error NoteTooLong();
    error EmptyNote();
    error NotEscrowParty();

    modifier onlyPayer(uint256 id) {
        if (msg.sender != escrows[id].payer) revert NotPayer();
        _;
    }

    modifier onlyPayee(uint256 id) {
        if (msg.sender != escrows[id].payee) revert NotPayee();
        _;
    }

    modifier onlyParticipant(uint256 id) {
        Escrow storage e = escrows[id];
        if (msg.sender != e.payer && msg.sender != e.payee) revert NotParticipant();
        _;
    }

    /// @dev Payer, payee, or the named arbiter (if any) — anyone with a legitimate
    ///      stake in this escrow's outcome.
    modifier onlyEscrowParty(uint256 id) {
        Escrow storage e = escrows[id];
        bool isParty = msg.sender == e.payer
            || msg.sender == e.payee
            || (e.arbiter != address(0) && msg.sender == e.arbiter);
        if (!isParty) revert NotEscrowParty();
        _;
    }

    /// @notice Create and fund an escrow in one transaction.
    /// @dev Caller must have approved this contract for at least `amount` of `token` beforehand.
    /// @param payee Address that receives funds on release.
    /// @param arbiter Optional tie-breaker address. Pass address(0) for none.
    /// @param token USDC (or any standard ERC-20) contract address.
    /// @param amount Amount of `token` to lock, in the token's smallest unit (USDC = 6 decimals).
    /// @param deadline Unix timestamp after which the payer may reclaim funds unilaterally.
    /// @param description Short human-readable label for what this escrow is paying for.
    function createAndFund(
        address payee,
        address arbiter,
        address token,
        uint256 amount,
        uint256 deadline,
        string calldata description
    ) external returns (uint256 id) {
        if (payee == address(0) || token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (deadline <= block.timestamp) revert DeadlineInPast();

        id = escrowCount++;
        escrows[id] = Escrow({
            payer: msg.sender,
            payee: payee,
            arbiter: arbiter,
            token: token,
            amount: amount,
            deadline: deadline,
            description: description,
            status: Status.Funded
        });

        bool ok = IERC20(token).transferFrom(msg.sender, address(this), amount);
        if (!ok) revert TransferFailed();

        emit EscrowCreated(id, msg.sender, payee, arbiter, token, amount, deadline, description);
    }

    /// @notice Payer confirms the deliverable was received and releases funds to the payee.
    function release(uint256 id) external onlyPayer(id) {
        Escrow storage e = escrows[id];
        if (e.status != Status.Funded) revert WrongStatus();

        e.status = Status.Released;
        bool ok = IERC20(e.token).transfer(e.payee, e.amount);
        if (!ok) revert TransferFailed();

        emit Released(id, e.payee, e.amount);
    }

    /// @notice Payee voluntarily returns funds to the payer (e.g. can't complete the work).
    function refundByPayee(uint256 id) external onlyPayee(id) {
        Escrow storage e = escrows[id];
        if (e.status != Status.Funded) revert WrongStatus();

        e.status = Status.Refunded;
        bool ok = IERC20(e.token).transfer(e.payer, e.amount);
        if (!ok) revert TransferFailed();

        emit Refunded(id, e.payer, e.amount);
    }

    /// @notice Either party raises a dispute, freezing the escrow for arbiter review.
    /// @dev Requires an arbiter to have been set at creation time.
    function raiseDispute(uint256 id) external onlyParticipant(id) {
        Escrow storage e = escrows[id];
        if (e.status != Status.Funded) revert WrongStatus();
        if (e.arbiter == address(0)) revert NoArbiterSet();

        e.status = Status.Disputed;
        emit Disputed(id, msg.sender);
    }

    /// @notice Arbiter resolves a dispute, sending the full amount to whichever party they pick.
    /// @param winner Must be either the payer or the payee of this escrow.
    function resolveDispute(uint256 id, address winner) external {
        Escrow storage e = escrows[id];
        if (msg.sender != e.arbiter) revert NotArbiter();
        if (e.status != Status.Disputed) revert WrongStatus();
        if (winner != e.payer && winner != e.payee) revert NotParticipant();

        e.status = (winner == e.payee) ? Status.Released : Status.Refunded;
        bool ok = IERC20(e.token).transfer(winner, e.amount);
        if (!ok) revert TransferFailed();

        emit Resolved(id, msg.sender, winner, e.amount);
        if (winner == e.payee) {
            emit Released(id, winner, e.amount);
        } else {
            emit Refunded(id, winner, e.amount);
        }
    }

    /// @notice Safety net: once the deadline has passed, the payer can reclaim funds
    ///         unilaterally — even from a Disputed state with an unresponsive arbiter.
    ///         This guarantees funds are never permanently stuck.
    function reclaimAfterDeadline(uint256 id) external onlyPayer(id) {
        Escrow storage e = escrows[id];
        if (e.status != Status.Funded && e.status != Status.Disputed) revert WrongStatus();
        if (block.timestamp < e.deadline) revert DeadlineNotPassed();

        e.status = Status.Refunded;
        bool ok = IERC20(e.token).transfer(e.payer, e.amount);
        if (!ok) revert TransferFailed();

        emit Refunded(id, e.payer, e.amount);
    }

    /// @notice Attach a permanent, public note to an escrow — for sharing proof of
    ///         work, explaining a dispute, or any other context the payer, payee,
    ///         or arbiter want on the record. There is no edit or delete: this is
    ///         a tamper-proof log, not a private chat. Anyone watching the chain
    ///         can read it, and it costs a small amount of gas to post.
    /// @dev Requires the escrow to exist (payer != address(0) check via onlyEscrowParty
    ///      implicitly reading escrows[id], which is zero-valued for unknown ids and
    ///      thus fails the party check for any real caller).
    function addNote(uint256 id, string calldata text) external onlyEscrowParty(id) {
        uint256 len = bytes(text).length;
        if (len == 0) revert EmptyNote();
        if (len > MAX_NOTE_LENGTH) revert NoteTooLong();

        escrowNotes[id].push(Note({
            author: msg.sender,
            timestamp: block.timestamp,
            text: text
        }));

        emit NoteAdded(id, msg.sender, escrowNotes[id].length - 1);
    }

    /// @notice Read the full note thread for an escrow. Public — note content is
    ///         already permanently visible on-chain to anyone who looks, so there's
    ///         no access control on reading (only on who can add new ones).
    function getNotes(uint256 id) external view returns (Note[] memory) {
        return escrowNotes[id];
    }

    /// @notice Convenience view for frontends.
    function getEscrow(uint256 id) external view returns (Escrow memory) {
        return escrows[id];
    }
}
