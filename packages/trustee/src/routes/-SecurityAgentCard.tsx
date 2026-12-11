// spec: docs/frontend/trustee-flows.md#security-agent-actions-2666
import { useState } from "react";
import { Button, InlineError } from "@pipeline/ui";
import { securityReasonHash } from "@pipeline/wallet-connect";
import { useSecurityAgentAction } from "@/api/useSecurityMarks";
import { CardTitle } from "@/components/detail/DetailCard";
import { CARD_CLASS, INK, cardStyle } from "@/components/detail/detailTokens";
import {
  AGENT_ACTIONS,
  agentFieldError,
  agentParams,
  type AgentType,
} from "@/lib/securityAgent";
import { securityMarksErrorCopy } from "@/lib/securityMarks";
import { INPUT_CLASS } from "./-WireOutsSection";

export function SecurityAgentCard({
  chainId,
  loanId,
}: {
  chainId: number | null | undefined;
  loanId: number;
}) {
  const send = useSecurityAgentAction();
  const [type, setType] = useState<AgentType>("perfect");
  const [values, setValues] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  const { fields } = AGENT_ACTIONS[type];
  const formError = agentFieldError(fields, values);
  const error = send.error
    ? securityMarksErrorCopy(send.error, "Could not send this action.")
    : null;

  async function submit() {
    if (formError !== null || send.isPending) return;
    setSent(false);
    try {
      const params = await agentParams(
        type,
        loanId,
        values,
        securityReasonHash,
      );
      await send.mutateAsync({ chainId, type, params });
      setSent(true);
      setValues({});
    } catch {
      return;
    }
  }

  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-security-agent"
    >
      <CardTitle>Security agent actions</CardTitle>
      <select
        data-testid="security-agent-type"
        className={INPUT_CLASS}
        value={type}
        onChange={(event) => {
          setType(event.target.value as AgentType);
          setValues({});
          setSent(false);
        }}
      >
        {Object.entries(AGENT_ACTIONS).map(([key, a]) => (
          <option key={key} value={key}>
            {a.label}
          </option>
        ))}
      </select>
      {fields.map((field) => (
        <label key={field.key} className="flex flex-col gap-2 text-sm">
          {field.label}
          {Array.isArray(field.kind) ? (
            <select
              data-testid={`security-agent-${field.key}`}
              className={INPUT_CLASS}
              value={values[field.key] ?? ""}
              onChange={(e) =>
                setValues({ ...values, [field.key]: e.target.value })
              }
            >
              <option value="" />
              {field.kind.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              data-testid={`security-agent-${field.key}`}
              className={INPUT_CLASS}
              value={values[field.key] ?? ""}
              onChange={(e) =>
                setValues({ ...values, [field.key]: e.target.value })
              }
            />
          )}
        </label>
      ))}
      {sent && (
        <p
          data-testid="security-agent-result"
          className="text-[13px]"
          style={{ color: INK }}
        >
          Sent for approval. It appears in My Actions.
        </p>
      )}
      {error && (
        <div role="alert" data-testid="security-agent-error">
          <InlineError message={error.message} details={error.details} />
        </div>
      )}
      <Button
        type="button"
        variant="primary-blue"
        size="m"
        data-testid="security-agent-submit"
        disabled={formError !== null || send.isPending}
        onClick={() => void submit()}
      >
        Send
      </Button>
    </div>
  );
}
