// spec: docs/frontend/trustee-flows.md#repayment-recovery-1711
import { describe, it, expect } from "vitest";
import type { RecoveryRow } from "@/api/useRepaymentRecovery";
import type { TrusteeAction } from "@/api/useTrusteeActions";
import {
  correctedBlockedReason,
  NO_CASH_REPORTER_ROLE,
  NO_COUNCIL_ROLE,
  recoveryCardState,
  REVERSE_FIRST,
  reverseBlockedReason,
} from "./-repayment-recovery";

const STELLAR = 99_000_001;

function row(
  over: Partial<RecoveryRow["repayment"]>,
  reversed = false,
): RecoveryRow {
  return {
    repaymentId: 0,
    reversed,
    minter: {
      cash: "500",
      principal: "0",
      interestMinted: "0",
      feeShares: "0",
      carvedOut: false,
      saleId: 0,
      reversed,
    },
    repayment: {
      offtaker_received: "500",
      senior_principal_repaid: "0",
      senior_interest: "0",
      equity_distributed: "500",
      mgmt_fee: "0",
      perf_fee: "0",
      oet_alloc: "0",
      ...over,
    },
  };
}

const sent = (status: string) => ({ id: "a", status }) as TrusteeAction;

describe("recoveryCardState", () => {
  const base = { onchainStatus: "Performing", stellar: true, symptoms: true };

  it("shows only for a mis-split repayment on a loan with the symptoms", () => {
    expect(recoveryCardState({ ...base, rows: [row({})] })).toBe("eligible");
    const wellSplit = row({
      senior_principal_repaid: "500",
      equity_distributed: "0",
    });
    expect(recoveryCardState({ ...base, rows: [wellSplit] })).toBe("hidden");
    expect(
      recoveryCardState({ ...base, symptoms: false, rows: [row({})] }),
    ).toBe("hidden");
    expect(
      recoveryCardState({ ...base, onchainStatus: "Closed", rows: [row({})] }),
    ).toBe("hidden");
  });

  it("waits for the corrected repayment once the latest repayment is reversed", () => {
    const rows = [row({}, true)];
    expect(recoveryCardState({ ...base, symptoms: false, rows })).toBe(
      "awaiting-corrected-repayment",
    );
  });

  it("is blocked on EVM", () => {
    expect(recoveryCardState({ ...base, stellar: false, rows: [] })).toBe(
      "blocked-evm",
    );
  });
});

describe("reverseBlockedReason", () => {
  const base = {
    councilVault: "GCOUNCIL",
    action: "execute-now" as const,
    readyAt: 0,
    nowSec: 100,
    cash: "500",
    bankCash: "500",
    sent: null,
    chainId: STELLAR,
  };

  it("needs the Risk Council role", () => {
    expect(reverseBlockedReason({ ...base, councilVault: undefined })).toBe(
      NO_COUNCIL_ROLE,
    );
    expect(reverseBlockedReason({ ...base, action: "no-role" })).toBe(
      NO_COUNCIL_ROLE,
    );
    expect(reverseBlockedReason(base)).toBeNull();
  });

  it("needs bank cash covering the original cash to execute", () => {
    expect(reverseBlockedReason({ ...base, bankCash: "499" })).toMatch(
      /below this repayment's cash/,
    );
    expect(
      reverseBlockedReason({ ...base, action: "schedule", bankCash: "0" }),
    ).toBeNull();
  });

  it("waits for the ready time and for an in-flight reversal", () => {
    expect(
      reverseBlockedReason({
        ...base,
        action: "execute-scheduled",
        readyAt: 200,
      }),
    ).toMatch(/Executable from/);
    expect(
      reverseBlockedReason({
        ...base,
        action: "execute-scheduled",
        readyAt: 50,
      }),
    ).toBeNull();
    expect(
      reverseBlockedReason({ ...base, sent: sent("waiting_approval") }),
    ).toMatch(/Fordefi/);
    expect(reverseBlockedReason({ ...base, sent: sent("failed") })).toBeNull();
  });
});

describe("correctedBlockedReason", () => {
  const base = {
    reversed: true,
    cashReporterVault: "GCASH",
    valueDate: 1_700_000_000,
    indexed: true,
    corrected: row({}).repayment,
    splitError: null,
    sent: null,
  };

  it("waits for the reversal to be confirmed on chain", () => {
    expect(correctedBlockedReason({ ...base, reversed: false })).toBe(
      REVERSE_FIRST,
    );
    expect(correctedBlockedReason({ ...base, indexed: false })).toMatch(
      /index the reversal/,
    );
    expect(correctedBlockedReason(base)).toBeNull();
  });

  it("needs the Cash reporter role", () => {
    expect(
      correctedBlockedReason({ ...base, cashReporterVault: undefined }),
    ).toBe(NO_CASH_REPORTER_ROLE);
  });

  it("is not sent twice", () => {
    expect(
      correctedBlockedReason({ ...base, sent: sent("queued") }),
    ).not.toBeNull();
    expect(
      correctedBlockedReason({ ...base, sent: sent("rebuild_needed") }),
    ).toBeNull();
  });
});
