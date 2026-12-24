import type { RuleDraft } from "~/utils/alerts-types";

/** Opens the new rule window on a ready-made rule, over the page that asked. AiAlertHost draws it. */
export function useNewAlert() {
  const draft = useState<RuleDraft | null>("new-alert", () => null);
  function createAlert(next: RuleDraft) {
    draft.value = next;
  }
  return { draft, createAlert };
}
