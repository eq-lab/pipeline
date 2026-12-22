// spec: docs/frontend/trustee-flows.md#transactions
import {
  describePending,
  type PendingRecord,
} from "@pipeline/wallet-connect/record-then-sign";

export function confirmPendingTx(
  message: string,
  pending: PendingRecord[],
): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className =
    "m-auto max-w-[560px] rounded-[4px] bg-[color:var(--color-pipeline-surface)] p-[26px] text-[color:var(--color-pipeline-ink)]";
  const text = document.createElement("p");
  text.textContent = message;
  dialog.append(text);
  for (const record of pending) {
    const link = document.createElement("a");
    link.href = `/transactions?hash=${record.hash}`;
    link.target = "_blank";
    link.rel = "opener";
    link.className = "mt-3 block underline";
    link.textContent = describePending(record);
    dialog.append(link);
  }
  const form = document.createElement("form");
  form.method = "dialog";
  form.className = "mt-4 flex justify-end gap-4";
  for (const [value, label] of [
    ["cancel", "Cancel"],
    ["sign", "Sign anyway"],
  ] as const) {
    const button = document.createElement("button");
    button.value = value;
    button.textContent = label;
    button.className = "underline";
    form.append(button);
  }
  dialog.append(form);
  dialog.addEventListener("keydown", (e) => e.stopPropagation());
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "sign");
    });
    dialog.showModal();
  });
}
