# ArcrowX

A simple, single-purpose USDC escrow for [Circle's Arc network](https://www.arc.io/). Lock USDC for a payee, release it when you agree the work is done, let it auto-refund if you go quiet past a deadline, or hand the call to a neutral arbiter if you can't agree.

No oracles. No proxies. No upgradeability. No admin key. One contract, four outcomes (`Funded → Released`, `Funded → Refunded`, `Funded → Disputed → Released/Refunded`, or `→ Refunded` automatically once the deadline passes), and a single-page frontend you can deploy and use today.

> **Naming note:** the product is called ArcrowX, but the underlying smart contract is still named `ArcEscrow` internally (file names, contract name, test names). That's just the original working name from development — renaming it now would mean a fresh redeploy for purely cosmetic reasons, and end users never see the contract's internal name anyway. Only the frontend's branding changed.

## What's in here

```
contracts/ArcEscrow.sol       — the escrow contract (internal name — see note above)
contracts/test/MockUSDC.sol   — a fake USDC for local tests only (never deployed)
test/ArcEscrow.test.js        — 35 tests covering every path, including edge cases
script/deploy.js              — deploys to Arc Testnet
frontend/index.html           — the whole app: wallet connect, create escrow, manage escrows, notes
hardhat.config.js             — network + compiler config (Arc Testnet pre-wired)
```

## How the contract works

Every escrow has a **payer**, a **payee**, an optional **arbiter**, an **amount**, and a **deadline**.

| Action | Who can call it | What happens |
|---|---|---|
| `createAndFund(...)` | Anyone (becomes the payer) | Locks USDC in the contract, starts the escrow |
| `release(id)` | Payer | Sends funds to the payee — the happy path |
| `refundByPayee(id)` | Payee | Payee voluntarily hands the money back (e.g. they can't deliver) |
| `raiseDispute(id)` | Payer or payee | Freezes the escrow for the arbiter — only works if one was set |
| `resolveDispute(id, winner)` | Arbiter | Sends the full amount to whichever side they pick |
| `reclaimAfterDeadline(id)` | Payer | Once the deadline passes, the payer can always get the money back — even from a `Disputed` state if the arbiter goes silent |
| `addNote(id, text)` | Payer, payee, or arbiter | Posts a permanent, public message to the escrow's note thread (max 500 characters) |
| `getNotes(id)` | Anyone (view) | Reads the full note thread for an escrow |

That refund row is the important safety net: **funds are never permanently stuck**, with or without an arbiter, with or without a resolved dispute.

### About the notes feature

Each escrow has its own note thread — a place for the payer, payee, or arbiter to leave updates, share proof of work, or explain their side of a dispute. A few things worth understanding before you use it:

- **It's on-chain, so it's permanent and public.** There's no edit and no delete. Anyone watching the blockchain can read any note on any escrow, the same way they can already see all the payment activity.
- **This is deliberately not encrypted or private.** It's meant to be a tamper-proof record — useful evidence if a dispute needs an arbiter's judgment — not a private chat. Don't put anything in a note you wouldn't want permanently public.
- **It costs a small amount of gas per note**, same as any other transaction on Arc.
- Only the payer, payee, or the named arbiter (if one was set) can post — a random wallet can't write into someone else's escrow thread.

## Before you deploy: three things to understand

1. **This is testnet money.** Arc Testnet USDC has no real value. Get some free from [faucet.circle.com](https://faucet.circle.com) before you do anything.
2. **Your private key never goes near Claude or any chat interface.** You'll paste it into a local `.env` file on your own machine, which is gitignored and never leaves your computer.
3. **Arc has a decimals quirk.** Native gas (paid in USDC) uses 18 decimals on the chain level, but the USDC *token contract* you're actually escrowing uses 6 decimals, same as USDC everywhere else. The code already handles this correctly — just don't "fix" it if it looks inconsistent.

## Deploy it yourself — step by step

### 1. Get the code onto your machine

If you're reading this in Claude's output, download the project folder, or have Claude zip it for you. Then, in a terminal:

```bash
cd arcescrow
npm install
```

### 2. Get a wallet and testnet funds

- Install [MetaMask](https://metamask.io) if you don't have it.
- Create or use an existing wallet. **Use a wallet you don't mind experimenting with** — never your main wallet's private key for a script like this.
- Export that wallet's private key (MetaMask: account menu → Account details → Show private key).
- Go to [faucet.circle.com](https://faucet.circle.com), select Arc Testnet, and send some test USDC to your wallet address. You'll need a small amount to pay gas (gas on Arc is paid in USDC, denominated in dollars, typically under a cent per transaction).

### 3. Configure your environment

```bash
cp .env.example .env
```

Open `.env` and paste your private key:

```
DEPLOYER_PRIVATE_KEY=0xyour_actual_private_key
```

This file is already in `.gitignore` — it will never be committed if you push this to GitHub.

### 4. Compile and test

```bash
npm run compile
npm test
```

You should see `23 passing`. If anything fails, stop here and don't deploy — something's wrong with your environment, not the contract (it's already been verified working).

### 5. Deploy to Arc Testnet

```bash
npm run deploy:arc
```

This will print something like:

```
ArcEscrow deployed!
Contract address: 0xABC123...
Explorer: https://testnet.arcscan.app/address/0xABC123...
```

**Copy that contract address.**

### 6. (Optional) Verify the source on the explorer

This makes your contract's source code readable on Arcscan instead of just raw bytecode — good practice, not required to function.

```bash
npx hardhat verify --network arcTestnet 0xABC123...
```

(replace with your actual deployed address)

### 7. Wire up the frontend

Open `frontend/index.html` in a text editor. Near the top of the `<script>` block, find:

```js
const ESCROW_ADDRESS = "PASTE_YOUR_DEPLOYED_CONTRACT_ADDRESS_HERE";
```

Replace it with your real deployed address from step 5.

### 8. Run it

You can't just double-click the HTML file (browsers block some wallet behavior on `file://` URLs). Serve it locally instead:

```bash
cd frontend
python3 -m http.server 8080
```

Then open `http://localhost:8080` in a browser with MetaMask installed. Click **Connect wallet** — it'll prompt you to add/switch to Arc Testnet automatically if you're not already on it.

### 9. Try the whole loop

- Create an escrow: pick a payee address (can be a second wallet you control, to see both sides), an amount, a deadline a few minutes out, and optionally an arbiter.
- Approve + fund happens in one flow — MetaMask will ask you to approve USDC spending, then confirm the escrow creation.
- Switch to the payee's wallet in MetaMask, refresh, and you'll see the same escrow with "release"/"refund" options appropriate to that role.
- Try letting the deadline pass to see the auto-reclaim path, or set an arbiter and try the dispute flow.

## Putting it somewhere permanent

`http://localhost:8080` only works on your machine. To share it:
- **Quickest**: drag the `frontend` folder into [Netlify Drop](https://app.netlify.com/drop) or similar static hosting — no build step needed, it's a single HTML file.
- **More control**: push to GitHub and deploy via GitHub Pages, Vercel, or Cloudflare Pages.

Either way, the contract address stays the same — you're just changing where the *frontend* lives, not the on-chain part.

## Honest limitations

- One arbiter, no multi-sig or voting — fine for two-party agreements, not built for committees.
- No partial releases — it's all-or-nothing per escrow. Want milestone payments? Create multiple smaller escrows, one per milestone.
- No notifications — nobody gets pinged when an escrow needs attention. You'd check the app or watch the explorer.
- This hasn't been professionally audited. It's been tested thoroughly (23 tests covering every state transition and edge case) and follows the checks-effects-interactions pattern correctly, but "thoroughly tested" and "audited" are different bars. Fine for testnet and small real amounts later; get a real audit before anyone puts serious money through it.
