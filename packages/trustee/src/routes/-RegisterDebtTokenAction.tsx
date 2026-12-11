// spec: docs/frontend/trustee-flows.md#register-debt-token-1766
import { InlineError } from "@pipeline/ui";
import {
  dealTokenConfigured,
  useLoanDeal,
  useRegisterDeal,
} from "@/api/useDealToken";
import { SentForApproval } from "@/components/SentForApproval";
import { CardTitle } from "@/components/detail/DetailCard";
import {
  BRAND,
  CARD_CLASS,
  INK_MUTED,
  cardStyle,
} from "@/components/detail/detailTokens";
import { debtTokenView } from "@/lib/dealToken";
import { toUserError } from "@/utils/userError";

const BUTTON_CLASS =
  "inline-flex h-[40px] w-fit items-center rounded-[4px] px-[16px] font-[family-name:var(--font-body)] text-[16px] text-white disabled:cursor-not-allowed disabled:opacity-50";
const NOTE_CLASS =
  "font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]";

export function RegisterDebtTokenAction({
  chainId,
  loanId,
  variant,
}: {
  chainId: number | null | undefined;
  loanId: number | null | undefined;
  variant: "card" | "inline";
}) {
  const deal = useLoanDeal(chainId, loanId);
  const view = debtTokenView(chainId, dealTokenConfigured(chainId), deal);
  const register = useRegisterDeal();

  if (view.kind === "hidden") return null;
  if (view.kind === "registered") {
    return variant === "inline" ? (
      <p
        data-testid="register-debt-token-registered"
        className={`${NOTE_CLASS} break-all`}
        style={{ color: INK_MUTED }}
      >
        Debt token registered · {view.debt}
      </p>
    ) : null;
  }

  const disabled =
    view.kind === "blocked" || register.isPending || loanId == null;
  const error = register.error
    ? toUserError(
        register.error,
        "Could not register the debt token. Please try again.",
      )
    : null;

  const body = (
    <>
      <p className={NOTE_CLASS} style={{ color: INK_MUTED }}>
        This loan has no debt token yet. Registering it creates the on-chain
        token for the loan.
      </p>
      {view.kind === "blocked" && (
        <p
          data-testid="register-debt-token-note"
          className={NOTE_CLASS}
          style={{ color: INK_MUTED }}
        >
          {view.reason}
        </p>
      )}
      {view.kind === "unregistered" && (
        <button
          type="button"
          data-testid="register-debt-token-button"
          disabled={disabled}
          onClick={() => {
            if (loanId == null) return;
            register.reset();
            void register.mutateAsync({ loanId, chainId }).catch(() => {});
          }}
          className={BUTTON_CLASS}
          style={{ backgroundColor: BRAND }}
        >
          {register.isPending ? "Sending…" : "Register debt token"}
        </button>
      )}
      <SentForApproval
        action={register.data?.action}
        what="Debt token registration"
      />
      {error && (
        <div data-testid="register-debt-token-error">
          <InlineError
            message={error.message}
            details={error.details}
            className="block text-[14px]"
          />
        </div>
      )}
    </>
  );

  return variant === "card" ? (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="register-debt-token"
    >
      <CardTitle>Debt token</CardTitle>
      {body}
    </div>
  ) : (
    <div
      className="flex flex-col items-start gap-[10px]"
      data-testid="register-debt-token"
    >
      {body}
    </div>
  );
}
