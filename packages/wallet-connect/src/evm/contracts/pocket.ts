// spec: docs/product-specs/staking.md#default-pockets
// PipelinePocket (pipeline-contracts@0bbec7b src/pocket/PocketUpgradeable.sol).
const loanIdInput = { name: "loanId", type: "uint256" } as const;
const holderInput = { name: "holder", type: "address" } as const;

export const pocketAbi = [
  {
    type: "function",
    name: "pocket",
    stateMutability: "view",
    inputs: [loanIdInput],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "snapshotBlock", type: "uint256" },
          { name: "supplyAtSnapshot", type: "uint256" },
          { name: "held", type: "uint256" },
          { name: "reserved", type: "uint256" },
          { name: "releasedTotal", type: "uint256" },
          { name: "releasedPrincipal", type: "uint256" },
          { name: "burnedTotal", type: "uint256" },
          { name: "claimedTotal", type: "uint256" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "claimable",
    stateMutability: "view",
    inputs: [loanIdInput, holderInput],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "claimed",
    stateMutability: "view",
    inputs: [loanIdInput, holderInput],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "releasable",
    stateMutability: "view",
    inputs: [loanIdInput],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "holding",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [loanIdInput],
    outputs: [{ name: "paid", type: "uint256" }],
  },
  {
    type: "event",
    name: "Claimed",
    inputs: [
      { name: "loanId", type: "uint256", indexed: true },
      { name: "holder", type: "address", indexed: true },
      { name: "paid", type: "uint256", indexed: false },
    ],
  },
  {
    type: "error",
    name: "PocketNotOpened",
    inputs: [loanIdInput],
  },
] as const;

export const POCKET_NOT_OPENED = "PocketNotOpened";
