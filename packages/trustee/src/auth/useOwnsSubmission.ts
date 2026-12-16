// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/api/client";
import type { SubmissionView } from "@/api/useLoanSubmissions";
import { useCanAct } from "./useCanAct";

export function useOwnsSubmission(id: number): boolean {
  const isOriginator = useCanAct("submitLoan");
  const { data } = useQuery<SubmissionView[], Error>({
    queryKey: ["loan-submissions", "mine"],
    queryFn: () => apiFetch<SubmissionView[]>("/v1/loan-book/submissions/mine"),
    enabled: isOriginator,
  });
  return isOriginator && (data?.some((s) => s.id === id) ?? false);
}
