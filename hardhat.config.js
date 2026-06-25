require("@nomicfoundation/hardhat-toolbox");
const { task } = require("hardhat/config");
const path = require("path");
require("dotenv").config();

const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");

task(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  // Use the locally-installed pure-JS solc package instead of downloading a
  // native binary — this sandbox's network egress doesn't allow
  // binaries.soliditylang.org, but registry.npmjs.org is allowed.
  return {
    compilerPath: path.join(__dirname, "node_modules", "solc", "soljson.js"),
    isSolcJs: true,
    version: args.solcVersion,
    longVersion: args.solcVersion,
  };
});

const DEPLOYER_PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY || "";

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 }
    }
  },
  networks: {
    arcTestnet: {
      url: "https://rpc.testnet.arc.network",
      chainId: 5042002,
      accounts: DEPLOYER_PRIVATE_KEY ? [DEPLOYER_PRIVATE_KEY] : [],
    },
  },
  // Arc Testnet's explorer (testnet.arcscan.app) runs Blockscout, which
  // exposes an Etherscan-compatible verification API. No real API key is
  // needed — Blockscout accepts any non-empty string here.
  etherscan: {
    apiKey: {
      arcTestnet: "blockscout-no-key-needed",
    },
    customChains: [
      {
        network: "arcTestnet",
        chainId: 5042002,
        urls: {
          apiURL: "https://testnet.arcscan.app/api",
          browserURL: "https://testnet.arcscan.app",
        },
      },
    ],
  },
};
