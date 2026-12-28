// EVM LP journey without Sumsub: a KYB Passed LP's linked wallet is allowed, gets its deposit voucher and claims; see docs/e2e.md "EVM KYB LP journey".

import type { Journey } from "../lib/journey";
import { read, send, setupEvmWorld, type EvmWorld } from "../lib/evm-world";
import { psql, until } from "../lib/stellar-world";
import { depositManagerAbi } from "../../../packages/frontend/src/wallet/evm/abis/depositManager";
import { erc20Abi } from "../../../packages/frontend/src/wallet/evm/abis/erc20";
import { voucher } from "./evm-lp";
import { check, need, verdict } from "./stellar-lp";

const DEPOSIT = 1_000_000_000n;

let w: EvmWorld;

const journey: Journey = {
  chain: "evm",
  name: "lp-kyb",
  steps: [
    { name: "world", run: async ({ tag, recorded }) => void (w = await setupEvmWorld(tag, recorded, "evm.kyb")) },
    {
      name: "deposit request, KYB Passed, claim",
      run: async ({ tag, recorded }) => {
        const me = w.lp.address;
        await send(w.lp, w.usdc, erc20Abi, "approve", [w.dm, DEPOSIT]);
        const id = await send<bigint>(w.lp, w.dm, depositManagerAbi, "requestDeposit", [DEPOSIT]);
        // The KYB review itself is out of scope, as in the Stellar AML journey.
        psql(tag, `UPDATE lps SET kyb_status = 'Passed' WHERE evm_address = '${me.toLowerCase()}';`);
        await until("the relayer to allow the KYB Passed LP on the WhitelistRegistry", async () => (await read<boolean>(w.whitelist, "isAllowed", [me])) || undefined);
        const sumsub = psql(tag, `SELECT COUNT(*) FROM lp_profiles WHERE wallet_address = '${me.toLowerCase()}' AND 2 IN (sumsub_kyc_status, sumsub_review_status, sumsub_aml_status);`);
        const v = await voucher("deposits", id, me);
        const before = await read<bigint>(w.plusd, "balanceOf", [me]);
        await send(w.lp, w.dm, depositManagerAbi, "claimDeposit", [id, v.signature]);
        recorded["evm.kyb.deposit"] = {
          amount: DEPOSIT.toString(),
          sumsubGreenProfiles: Number(sumsub),
          plusdDelta: ((await read<bigint>(w.plusd, "balanceOf", [me])) - before).toString(),
          claimedOnChain: (await read<{ claimed: boolean }>(w.dm, "requests", [id])).claimed,
        };
      },
    },
  ],
  checks: [
    check("evm.lp-kyb.deposit-claim", "A KYB Passed LP with a linked EVM address is allowed without Sumsub, and claimDeposit mints PLUSD", (r) => {
      const d = need(r, "evm.kyb.deposit");
      return verdict(d.sumsubGreenProfiles === 0 && d.plusdDelta === d.amount && d.claimedOnChain === true, JSON.stringify(d));
    }),
  ],
};

export default journey;
