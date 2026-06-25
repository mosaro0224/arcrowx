const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

describe("ArcEscrow", function () {
  let escrow, usdc;
  let payer, payee, arbiter, stranger;
  const AMOUNT = 1_000_000n; // 1.00 USDC (6 decimals)

  beforeEach(async function () {
    [payer, payee, arbiter, stranger] = await ethers.getSigners();

    const USDC = await ethers.getContractFactory("MockUSDC");
    usdc = await USDC.deploy();

    const Escrow = await ethers.getContractFactory("ArcEscrow");
    escrow = await Escrow.deploy();

    // Fund payer with mock USDC and approve the escrow contract
    await usdc.mint(payer.address, AMOUNT * 10n);
    await usdc.connect(payer).approve(escrow.target, AMOUNT * 10n);
  });

  async function futureDeadline(secondsFromNow = 3600) {
    const latest = await time.latest();
    return latest + secondsFromNow;
  }

  describe("createAndFund", function () {
    it("locks USDC and emits EscrowCreated", async function () {
      const deadline = await futureDeadline();
      const tx = await escrow
        .connect(payer)
        .createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Logo design");

      await expect(tx)
        .to.emit(escrow, "EscrowCreated")
        .withArgs(0, payer.address, payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Logo design");

      expect(await usdc.balanceOf(escrow.target)).to.equal(AMOUNT);
      const e = await escrow.getEscrow(0);
      expect(e.status).to.equal(0); // Funded
    });

    it("reverts on zero amount", async function () {
      const deadline = await futureDeadline();
      await expect(
        escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, 0, deadline, "x")
      ).to.be.revertedWithCustomError(escrow, "ZeroAmount");
    });

    it("reverts on past deadline", async function () {
      const past = (await time.latest()) - 10;
      await expect(
        escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, past, "x")
      ).to.be.revertedWithCustomError(escrow, "DeadlineInPast");
    });

    it("reverts on zero payee address", async function () {
      const deadline = await futureDeadline();
      await expect(
        escrow.connect(payer).createAndFund(ethers.ZeroAddress, arbiter.address, usdc.target, AMOUNT, deadline, "x")
      ).to.be.revertedWithCustomError(escrow, "ZeroAddress");
    });

    it("allows no arbiter (address zero)", async function () {
      const deadline = await futureDeadline();
      await expect(
        escrow.connect(payer).createAndFund(payee.address, ethers.ZeroAddress, usdc.target, AMOUNT, deadline, "x")
      ).to.not.be.reverted;
    });
  });

  describe("release (happy path)", function () {
    let id, deadline;
    beforeEach(async function () {
      deadline = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      id = 0;
    });

    it("only payer can release", async function () {
      await expect(escrow.connect(stranger).release(id)).to.be.revertedWithCustomError(escrow, "NotPayer");
      await expect(escrow.connect(payee).release(id)).to.be.revertedWithCustomError(escrow, "NotPayer");
    });

    it("transfers funds to payee and updates status", async function () {
      await expect(escrow.connect(payer).release(id))
        .to.emit(escrow, "Released")
        .withArgs(id, payee.address, AMOUNT);

      expect(await usdc.balanceOf(payee.address)).to.equal(AMOUNT);
      const e = await escrow.getEscrow(id);
      expect(e.status).to.equal(1); // Released
    });

    it("cannot release twice", async function () {
      await escrow.connect(payer).release(id);
      await expect(escrow.connect(payer).release(id)).to.be.revertedWithCustomError(escrow, "WrongStatus");
    });
  });

  describe("refundByPayee", function () {
    let id;
    beforeEach(async function () {
      const deadline = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      id = 0;
    });

    it("only payee can voluntarily refund", async function () {
      await expect(escrow.connect(payer).refundByPayee(id)).to.be.revertedWithCustomError(escrow, "NotPayee");
    });

    it("returns funds to payer", async function () {
      const before = await usdc.balanceOf(payer.address);
      await expect(escrow.connect(payee).refundByPayee(id))
        .to.emit(escrow, "Refunded")
        .withArgs(id, payer.address, AMOUNT);
      expect(await usdc.balanceOf(payer.address)).to.equal(before + AMOUNT);
    });
  });

  describe("disputes", function () {
    let id, deadline;
    beforeEach(async function () {
      deadline = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      id = 0;
    });

    it("only payer or payee can raise a dispute", async function () {
      await expect(escrow.connect(stranger).raiseDispute(id)).to.be.revertedWithCustomError(escrow, "NotParticipant");
    });

    it("cannot dispute without an arbiter set", async function () {
      const deadline2 = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, ethers.ZeroAddress, usdc.target, AMOUNT, deadline2, "No arbiter job");
      await expect(escrow.connect(payer).raiseDispute(1)).to.be.revertedWithCustomError(escrow, "NoArbiterSet");
    });

    it("payee can raise dispute, moving status to Disputed", async function () {
      await expect(escrow.connect(payee).raiseDispute(id)).to.emit(escrow, "Disputed").withArgs(id, payee.address);
      const e = await escrow.getEscrow(id);
      expect(e.status).to.equal(3); // Disputed
    });

    it("only the named arbiter can resolve", async function () {
      await escrow.connect(payer).raiseDispute(id);
      await expect(escrow.connect(stranger).resolveDispute(id, payee.address)).to.be.revertedWithCustomError(
        escrow,
        "NotArbiter"
      );
    });

    it("arbiter resolving in favor of payee sends funds to payee", async function () {
      await escrow.connect(payer).raiseDispute(id);
      await expect(escrow.connect(arbiter).resolveDispute(id, payee.address))
        .to.emit(escrow, "Resolved")
        .withArgs(id, arbiter.address, payee.address, AMOUNT);
      expect(await usdc.balanceOf(payee.address)).to.equal(AMOUNT);
      const e = await escrow.getEscrow(id);
      expect(e.status).to.equal(1); // Released
    });

    it("arbiter resolving in favor of payer refunds payer", async function () {
      await escrow.connect(payee).raiseDispute(id);
      const before = await usdc.balanceOf(payer.address);
      await escrow.connect(arbiter).resolveDispute(id, payer.address);
      expect(await usdc.balanceOf(payer.address)).to.equal(before + AMOUNT);
      const e = await escrow.getEscrow(id);
      expect(e.status).to.equal(2); // Refunded
    });

    it("arbiter cannot resolve in favor of a non-participant", async function () {
      await escrow.connect(payer).raiseDispute(id);
      await expect(escrow.connect(arbiter).resolveDispute(id, stranger.address)).to.be.revertedWithCustomError(
        escrow,
        "NotParticipant"
      );
    });
  });

  describe("reclaimAfterDeadline (safety net)", function () {
    it("payer cannot reclaim before deadline", async function () {
      const deadline = await futureDeadline(3600);
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      await expect(escrow.connect(payer).reclaimAfterDeadline(0)).to.be.revertedWithCustomError(
        escrow,
        "DeadlineNotPassed"
      );
    });

    it("payer can reclaim after deadline passes while still Funded", async function () {
      const deadline = await futureDeadline(100);
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      await time.increase(200);

      const before = await usdc.balanceOf(payer.address);
      await expect(escrow.connect(payer).reclaimAfterDeadline(0))
        .to.emit(escrow, "Refunded")
        .withArgs(0, payer.address, AMOUNT);
      expect(await usdc.balanceOf(payer.address)).to.equal(before + AMOUNT);
    });

    it("payer can reclaim after deadline even from Disputed state (arbiter went silent)", async function () {
      const deadline = await futureDeadline(100);
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      await escrow.connect(payee).raiseDispute(0);
      await time.increase(200);

      await expect(escrow.connect(payer).reclaimAfterDeadline(0)).to.not.be.reverted;
      const e = await escrow.getEscrow(0);
      expect(e.status).to.equal(2); // Refunded
    });

    it("only the payer can reclaim, not the payee or a stranger", async function () {
      const deadline = await futureDeadline(100);
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      await time.increase(200);
      await expect(escrow.connect(payee).reclaimAfterDeadline(0)).to.be.revertedWithCustomError(escrow, "NotPayer");
    });

    it("cannot reclaim an already-released escrow", async function () {
      const deadline = await futureDeadline(100);
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      await escrow.connect(payer).release(0);
      await time.increase(200);
      await expect(escrow.connect(payer).reclaimAfterDeadline(0)).to.be.revertedWithCustomError(escrow, "WrongStatus");
    });
  });

  describe("multiple escrows are independent", function () {
    it("tracks separate state per escrow id", async function () {
      const deadline = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job A");
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT * 2n, deadline, "Job B");

      await escrow.connect(payer).release(0);
      const eA = await escrow.getEscrow(0);
      const eB = await escrow.getEscrow(1);
      expect(eA.status).to.equal(1); // Released
      expect(eB.status).to.equal(0); // still Funded
      expect(eB.amount).to.equal(AMOUNT * 2n);
    });
  });

  describe("notes", function () {
    let id, deadline;
    beforeEach(async function () {
      deadline = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline, "Job 1");
      id = 0;
    });

    it("payer can add a note", async function () {
      await expect(escrow.connect(payer).addNote(id, "Starting work today"))
        .to.emit(escrow, "NoteAdded")
        .withArgs(id, payer.address, 0);

      const notes = await escrow.getNotes(id);
      expect(notes.length).to.equal(1);
      expect(notes[0].author).to.equal(payer.address);
      expect(notes[0].text).to.equal("Starting work today");
    });

    it("payee can add a note", async function () {
      await escrow.connect(payee).addNote(id, "Here is the draft link");
      const notes = await escrow.getNotes(id);
      expect(notes[0].author).to.equal(payee.address);
    });

    it("arbiter can add a note", async function () {
      await escrow.connect(arbiter).addNote(id, "Reviewing the dispute");
      const notes = await escrow.getNotes(id);
      expect(notes[0].author).to.equal(arbiter.address);
    });

    it("a stranger cannot add a note", async function () {
      await expect(escrow.connect(stranger).addNote(id, "butting in")).to.be.revertedWithCustomError(
        escrow,
        "NotEscrowParty"
      );
    });

    it("cannot add an empty note", async function () {
      await expect(escrow.connect(payer).addNote(id, "")).to.be.revertedWithCustomError(escrow, "EmptyNote");
    });

    it("cannot add a note longer than MAX_NOTE_LENGTH", async function () {
      const maxLen = await escrow.MAX_NOTE_LENGTH();
      const tooLong = "a".repeat(Number(maxLen) + 1);
      await expect(escrow.connect(payer).addNote(id, tooLong)).to.be.revertedWithCustomError(escrow, "NoteTooLong");
    });

    it("accepts a note exactly at MAX_NOTE_LENGTH", async function () {
      const maxLen = await escrow.MAX_NOTE_LENGTH();
      const exact = "a".repeat(Number(maxLen));
      await expect(escrow.connect(payer).addNote(id, exact)).to.not.be.reverted;
    });

    it("preserves note order and multiple authors", async function () {
      await escrow.connect(payer).addNote(id, "First note");
      await escrow.connect(payee).addNote(id, "Second note");
      await escrow.connect(arbiter).addNote(id, "Third note");

      const notes = await escrow.getNotes(id);
      expect(notes.length).to.equal(3);
      expect(notes[0].text).to.equal("First note");
      expect(notes[1].text).to.equal("Second note");
      expect(notes[2].text).to.equal("Third note");
      expect(notes[0].author).to.equal(payer.address);
      expect(notes[1].author).to.equal(payee.address);
      expect(notes[2].author).to.equal(arbiter.address);
    });

    it("notes can be added regardless of escrow status (e.g. after release)", async function () {
      await escrow.connect(payer).release(id);
      await expect(escrow.connect(payer).addNote(id, "Thanks, paid in full")).to.not.be.reverted;
    });

    it("notes work fine with no arbiter set", async function () {
      const deadline2 = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, ethers.ZeroAddress, usdc.target, AMOUNT, deadline2, "No arbiter job");
      const noArbiterId = 1;
      await escrow.connect(payer).addNote(noArbiterId, "Just us two");
      await expect(escrow.connect(arbiter).addNote(noArbiterId, "trying to butt in")).to.be.revertedWithCustomError(
        escrow,
        "NotEscrowParty"
      );
    });

    it("getNotes returns an empty array for an escrow with no notes", async function () {
      const notes = await escrow.getNotes(id);
      expect(notes.length).to.equal(0);
    });

    it("note threads are independent per escrow id", async function () {
      const deadline2 = await futureDeadline();
      await escrow.connect(payer).createAndFund(payee.address, arbiter.address, usdc.target, AMOUNT, deadline2, "Job 2");
      await escrow.connect(payer).addNote(0, "Note on job 1");
      await escrow.connect(payer).addNote(1, "Note on job 2");

      const notesA = await escrow.getNotes(0);
      const notesB = await escrow.getNotes(1);
      expect(notesA.length).to.equal(1);
      expect(notesB.length).to.equal(1);
      expect(notesA[0].text).to.equal("Note on job 1");
      expect(notesB[0].text).to.equal("Note on job 2");
    });
  });
});
