import type { FlowResult } from "../classify/index.js";

const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return u || "(unknown page)";
  }
};

/**
 * A first guess at the cause, from the symptom, the page the flow ended on and the failed expectations.
 * Rule-based on purpose: it is reproducible and costs nothing. It is labelled as a suggestion in every report.
 */
export function suggestCause(r: FlowResult): string {
  const last = r.attempts.at(-1)!;
  const where = pathOf(last.url);
  const s = r.symptom.toLowerCase();
  const failedExpects = last.expects.filter((e) => !e.ok).map((e) => e.detail);

  if (r.classification === "BLOCKED_BY_POLICY") {
    if (/injection/.test(s)) return `A page in this flow contains text that tries to instruct the agent (prompt injection), and the next action was off-goal. Review the content served at ${where}.`;
    if (/allowlist/.test(s)) return `The flow tried to reach a destination outside the allowlist from ${where}. Check for links or form actions that point off-site.`;
    return `A policy rule stopped the flow on ${where}. See the policy events in the trace.`;
  }
  if (r.classification === "FLAKY") return `The flow failed once and passed on the re-run, which points at timing (slow email delivery, slow responses) rather than broken logic. It has gone flaky ${r.flakyCount24h ?? 1} times in 24 hours.`;
  if (/500|server error|internal server/.test(s)) return `The server returned an error on ${where}. Check the handler behind that request and its server logs.`;
  if (/no results/.test(s)) return `Search returns nothing for a term that matches existing products. Check the search query or index behind ${where}.`;
  if (/(button|link).*not on|not on .* page|is missing|hidden/.test(s)) return `A control the flow needs is missing or not visible on ${where}. Check the template and CSS for that page (for example display:none).`;
  if (/email.*(did not|never) arrive|not in the inbox|did not arrive/.test(s)) return `The expected email never reached the inbox. Check that the action on the app actually sends it, and the mailer.`;
  if (failedExpects.length) return `The UI steps completed but the expected result is missing (${failedExpects.join("; ")}). Check that the data is saved and shown where the flow looks for it.`;
  return `No rule matched. Compare the two attempts' traces and final screenshots.`;
}
