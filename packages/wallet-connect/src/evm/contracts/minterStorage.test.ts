// spec: docs/frontend/trustee-flows.md#arbitrum-one-cash-actions-2840
import { beforeEach, describe, expect, it, vi } from "vitest";

const wagmi = vi.hoisted(() => ({ readContract: vi.fn() }));

vi.mock("@wagmi/core", () => ({
  getConnection: vi.fn(),
  simulateContract: vi.fn(),
  writeContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: wagmi.readContract,
  getStorageAt: vi.fn(),
  getBytecode: vi.fn(),
  getPublicClient: () => ({}),
}));
vi.mock("../config", () => ({ initEvmWalletConnect: () => ({ id: "cfg" }) }));

import {
  encodeAbiParameters,
  getAddress,
  keccak256,
  toHex,
  type Hex,
} from "viem";
import {
  MINTER_STORAGE_SLOT,
  evmMinterMappingSlot,
  readEvmMinterCounters,
  readEvmRampRecords,
  readEvmWireInRecord,
  readEvmWireInRecords,
  readEvmWireOutRecord,
  readEvmWireOutRecords,
  readEvmYieldWallets,
} from "./minter";

const MINTER = "0x00000000000000000000000000000000000000cc";
const LP = "0x00000000000000000000000000000000000000dd";

const base = BigInt(MINTER_STORAGE_SLOT);
const field = (n: bigint): Hex => toHex(base + n, { size: 32 });
const entry = (n: bigint, id: number, offset = 0n): Hex =>
  toHex(
    BigInt(
      keccak256(
        encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }],
          [BigInt(id), base + n],
        ),
      ),
    ) + offset,
    { size: 32 },
  );
const word = (n: bigint): Hex => toHex(n, { size: 32 });

let storage: Map<string, Hex>;

beforeEach(() => {
  storage = new Map();
  wagmi.readContract.mockReset();
  wagmi.readContract.mockImplementation(
    async (_cfg: unknown, req: { functionName: string; args: [Hex] }) => {
      expect(req.functionName).toBe("extsload");
      return storage.get(req.args[0].toLowerCase()) ?? word(0n);
    },
  );
});

function put(slot: Hex, value: bigint) {
  storage.set(slot.toLowerCase(), word(value));
}

describe("EVM Minter storage reads (0bbec7b MinterStorage)", () => {
  it("derives mapping slots as keccak256(id, MinterStorageLocation + field)", () => {
    expect(evmMinterMappingSlot(16n, 4)).toBe(entry(16n, 4));
  });

  it("reports unset yield custodians from fields 26-27", async () => {
    put(field(26n), 1n);
    await expect(readEvmYieldWallets({ minter: MINTER })).resolves.toEqual({
      configured: false,
      balance: "0",
      allowance: "0",
    });
  });

  it("reads the yield source's USDC balance and allowance to the Minter", async () => {
    put(field(4n), 0xaan);
    put(field(26n), 0xbbn);
    put(field(27n), 0xccn);
    wagmi.readContract.mockImplementation(
      async (
        _cfg: unknown,
        req: { functionName: string; args: [Hex]; address: string },
      ) => {
        if (req.functionName === "extsload") {
          return storage.get(req.args[0].toLowerCase()) ?? word(0n);
        }
        expect(BigInt(req.address)).toBe(0xaan);
        expect(BigInt(req.args[0])).toBe(0xbbn);
        return req.functionName === "balanceOf" ? 7n : 5n;
      },
    );
    await expect(readEvmYieldWallets({ minter: MINTER })).resolves.toEqual({
      configured: true,
      balance: "7",
      allowance: "5",
    });
  });

  it("reads the wire-in, wire-out and ramp counters from fields 11-13", async () => {
    put(field(11n), 2n);
    put(field(12n), 3n);
    put(field(13n), 1n);
    await expect(readEvmMinterCounters({ minter: MINTER })).resolves.toEqual({
      nextWireInId: 2,
      nextWireOutId: 3,
      nextRampId: 1,
    });
  });

  it("decodes a wire-out: lp in the low 160 bits, status in the next byte, amount in slot+1", async () => {
    put(field(12n), 2n);
    put(entry(16n, 1), (1n << 160n) | BigInt(LP));
    put(entry(16n, 1, 1n), 7_500_000n);
    await expect(
      readEvmWireOutRecord({ minter: MINTER, id: 1 }),
    ).resolves.toEqual({
      id: 1,
      lp: getAddress(LP),
      status: "Settled",
      amount: "7500000",
    });
  });

  it("refuses a wire-out id at or past nextWireOutId", async () => {
    put(field(12n), 2n);
    await expect(
      readEvmWireOutRecord({ minter: MINTER, id: 2 }),
    ).rejects.toThrow(/MinterNonExistentWireOut/);
  });

  it("lists every wire-out below the counter", async () => {
    put(field(12n), 2n);
    put(entry(16n, 0), BigInt(LP));
    put(entry(16n, 0, 1n), 1n);
    put(entry(16n, 1), (2n << 160n) | BigInt(LP));
    put(entry(16n, 1, 1n), 2n);
    const rows = await readEvmWireOutRecords({ minter: MINTER });
    expect(rows.map((r) => [r.id, r.status, r.amount])).toEqual([
      [0, "Pending", "1"],
      [1, "Cancelled", "2"],
    ]);
  });

  it("decodes wire-ins from field 15", async () => {
    put(field(11n), 2n);
    put(entry(15n, 0), 1n);
    put(entry(15n, 0, 1n), 9n);
    put(entry(15n, 1), 3n);
    put(entry(15n, 1, 1n), 10n);
    await expect(readEvmWireInRecords({ minter: MINTER })).resolves.toEqual([
      { id: 0, status: "Escrowed", amount: "9" },
      { id: 1, status: "Returned", amount: "10" },
    ]);
  });

  it("refuses an unknown wire-in status instead of guessing", async () => {
    put(field(11n), 1n);
    put(entry(15n, 0), 9n);
    await expect(
      readEvmWireInRecord({ minter: MINTER, id: 0 }),
    ).rejects.toThrow(/unknown enum value 9/);
  });

  it("decodes ramps from field 17: direction byte 0, closed byte 1", async () => {
    put(field(13n), 2n);
    put(entry(17n, 0), 1n);
    put(entry(17n, 0, 1n), 5n);
    put(entry(17n, 1), 1n << 8n);
    put(entry(17n, 1, 1n), 6n);
    await expect(readEvmRampRecords({ minter: MINTER })).resolves.toEqual([
      { id: 0, direction: "BankToUsdc", closed: false, amount: "5" },
      { id: 1, direction: "UsdcToBank", closed: true, amount: "6" },
    ]);
  });
});
