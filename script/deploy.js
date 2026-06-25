const hre = require("hardhat");

// Arc Testnet's USDC contract — the token you'll actually escrow in production use.
const ARC_TESTNET_USDC = "0x3600000000000000000000000000000000000000";

async function main() {
  console.log("Deploying ArcEscrow to", hre.network.name, "...");

  const ArcEscrow = await hre.ethers.getContractFactory("ArcEscrow");
  const escrow = await ArcEscrow.deploy();
  await escrow.waitForDeployment();

  const address = await escrow.getAddress();
  console.log("\nArcEscrow deployed!");
  console.log("Contract address:", address);
  console.log("Explorer:", `https://testnet.arcscan.app/address/${address}`);
  console.log("\nArc Testnet USDC address (use this as the `token` param in createAndFund):");
  console.log(ARC_TESTNET_USDC);
  console.log("\nNext steps:");
  console.log("1. Save the contract address above into frontend/index.html (ESCROW_ADDRESS constant).");
  console.log("2. Verify the source on Arcscan (optional, makes the contract human-readable on the explorer):");
  console.log(`   npx hardhat verify --network arcTestnet ${address}`);
  console.log("3. Open frontend/index.html in a browser with MetaMask installed and try it.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
