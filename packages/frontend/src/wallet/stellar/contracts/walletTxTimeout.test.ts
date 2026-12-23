/** #2607: wallet-signed txs keep `maxTime - now >= 300`; simulation stubbed. */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  Account,
  rpc as SorobanRpc,
  StrKey,
  type Transaction,
} from "@stellar/stellar-sdk";
import { DepositManagerClient } from "./depositManager";
import { StakedPlusdClient } from "./stakedPlusd";
import { WithdrawalQueueClient } from "./withdrawalQueue";

vi.mock("../chain", () => ({
  sorobanRpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  READ_SIMULATION_SOURCE:
    "GDH66JAF6T5MD45GUGR7T7ITDRDX3Z5OMISPQZKK6LHJ3CW3VPC53KIU",
}));

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 1));
const USER = "GDH66JAF6T5MD45GUGR7T7ITDRDX3Z5OMISPQZKK6LHJ3CW3VPC53KIU";
const SIG = new Uint8Array(64);

afterEach(() => vi.restoreAllMocks());

describe("wallet-signed Stellar transactions (#2607)", () => {
  const builders: Record<string, (acc: Account) => Promise<string>> = {
    "deposit request": (a) =>
      new DepositManagerClient(CONTRACT).buildRequestDeposit(USER, 1n, a),
    "deposit claim": (a) =>
      new DepositManagerClient(CONTRACT).buildClaimRequest(1n, SIG, 9n, a),
    "withdrawal request": (a) =>
      new WithdrawalQueueClient(CONTRACT).buildRequestWithdrawal(USER, 1n, a),
    "withdrawal claim": (a) =>
      new WithdrawalQueueClient(CONTRACT).buildClaimRequest(1n, SIG, 9n, a),
    "stake deposit": (a) =>
      new StakedPlusdClient(CONTRACT).buildDeposit(USER, 1n, USER, a),
    "stake redeem": (a) =>
      new StakedPlusdClient(CONTRACT).buildRedeem(USER, 1n, USER, a),
    "stake withdraw": (a) =>
      new StakedPlusdClient(CONTRACT).buildWithdraw(USER, 1n, USER, a),
  };

  it.each(Object.entries(builders))(
    "%s expires >= 300 s out",
    async (_n, build) => {
      let built: Transaction | undefined;
      vi.spyOn(
        SorobanRpc.Server.prototype,
        "simulateTransaction",
      ).mockImplementation(async (tx) => {
        built = tx as Transaction;
        return { error: "stop" } as SorobanRpc.Api.SimulateTransactionResponse;
      });
      await expect(build(new Account(USER, "1"))).rejects.toThrow();
      const now = Math.floor(Date.now() / 1000);
      const maxTime = Number(built?.timeBounds?.maxTime);
      expect(maxTime - now).toBeGreaterThanOrEqual(299);
    },
  );
});
