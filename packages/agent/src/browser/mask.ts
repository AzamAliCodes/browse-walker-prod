import type { Locator, Page } from "playwright";

/** Text fields a screenshot could show typed test data in. */
const FIELDS = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea';

/**
 * Locators for the fields whose current value is one of the given test-data values, for `page.screenshot({ mask })`.
 * Matching by value masks exactly what was typed from the vault and leaves other evidence on the page visible.
 */
export async function fieldsHoldingValues(page: Page, values: readonly string[]): Promise<Locator[]> {
  const wanted = new Set(values.filter((v) => v.length >= 2));
  if (!wanted.size) return [];
  const fields = page.locator(FIELDS);
  const current = await fields.evaluateAll((els) => els.map((e) => (e as HTMLInputElement | HTMLTextAreaElement).value));
  return current.flatMap((value, i) => (value && wanted.has(value) ? [fields.nth(i)] : []));
}
