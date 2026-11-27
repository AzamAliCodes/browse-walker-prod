import type { RefInfo } from "./types.js";

export const INTERACTIVE_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch",
  "menuitem", "tab", "option", "slider", "spinbutton",
]);

export interface BuiltSnapshot {
  text: string;
  refs: RefInfo[];
  truncated: boolean;
}

export interface SnapshotOptions {
  url: string;
  title: string;
  /** Approximate token cap, estimated as 4 characters per token. */
  maxTokens?: number;
  /** Runs of more than this many sibling list items are collapsed. */
  maxListItems?: number;
}

interface Row {
  text: string;
  interactive: boolean;
}

const LINE = /^(\s*)- ([A-Za-z]+)(?: ("(?:[^"\\]|\\.)*"))?(.*)$/;
const URL_LINE = /^\s*- \/url: (.*)$/;
const SECRET_FIELD = /pass(word|code)?|secret|cvv|cvc|card|\bpin\b|token/i;
const LISTITEM =/^(\s*)- listitem\b/;

function unquote(q: string | undefined): string {
  if (!q) return "";
  try {
    return JSON.parse(q) as string;
  } catch {
    return q.slice(1, -1);
  }
}

function collapseLists(rows: Row[], maxItems: number): Row[] {
  const out: Row[] = [];
  let i = 0;
  while (i < rows.length) {
    const first = rows[i]!;
    const m = first.text.match(LISTITEM);
    if (!m) {
      out.push(first);
      i++;
      continue;
    }
    const indent = m[1]!;
    const run: Row[] = [];
    let items = 0;
    while (i < rows.length) {
      const t = rows[i]!.text;
      const isItem = LISTITEM.test(t) && t.match(LISTITEM)![1] === indent;
      const isChild = t.startsWith(indent + " ");
      if (!isItem && !(isChild && run.length)) break;
      if (isItem) items++;
      if (items <= maxItems) run.push(rows[i]!);
      i++;
    }
    out.push(...run);
    if (items > maxItems) out.push({ text: `${indent}- [${items - maxItems} more list items collapsed]`, interactive: false });
  }
  return out;
}

/** Turns Playwright's ariaSnapshot YAML into numbered refs, capped in size and wrapped as untrusted page data. */
export function buildSnapshot(yaml: string, opts: SnapshotOptions): BuiltSnapshot {
  const maxChars = (opts.maxTokens ?? 6000) * 4;
  const seen = new Map<string, number>();
  const refs: RefInfo[] = [];
  const rows: Row[] = [];
  let last: RefInfo | undefined;

  for (const raw of yaml.split("\n")) {
    if (!raw.trim()) continue;
    const u = raw.match(URL_LINE);
    if (u) {
      if (last) last.href = u[1];
      rows.push({ text: raw, interactive: false });
      continue;
    }
    const m = raw.match(LINE);
    const role = m?.[2];
    if (!m || !role || !INTERACTIVE_ROLES.has(role)) {
      rows.push({ text: raw, interactive: false });
      continue;
    }
    const indent = m[1] ?? "";
    const quoted = m[3];
    const name = unquote(quoted);
    const key = `${role}\u0000${name}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const info: RefInfo = { ref: `e${refs.length + 1}`, role, name, nth };
    refs.push(info);
    last = info;
    // ariaSnapshot includes typed values. Never let a secret-looking field's value reach the model or the trace.
    const rest = SECRET_FIELD.test(name) && /^:\s*\S/.test(m[4] ?? "") ? ": [redacted]" : (m[4] ?? "");
    rows.push({ text: `${indent}[${info.ref}] ${role}${quoted ? ` ${quoted}` : ""}${rest}`, interactive: true });
  }

  const collapsed = collapseLists(rows, opts.maxListItems ?? 15);
  let truncated = collapsed.length < rows.length;
  let body = collapsed.map((r) => r.text).join("\n");

  if (body.length > maxChars) {
    truncated = true;
    // Keep structure and every interactive element first, then hard-cut what still does not fit.
    const structural = /^\s*- (heading|\/url|form|main|navigation|banner|list)\b/;
    body = collapsed
      .filter((r) => r.interactive || structural.test(r.text))
      .map((r) => r.text)
      .join("\n");
    if (body.length > maxChars) body = body.slice(0, maxChars);
    body += "\n[snapshot truncated to fit the size cap]";
  }

  body = body.replaceAll("</untrusted_page", "<\\/untrusted_page");
  const kept = new Set((body.match(/\[e\d+\]/g) ?? []).map((s) => s.slice(1, -1)));
  const header = `<untrusted_page url=${JSON.stringify(opts.url)} title=${JSON.stringify(opts.title)}>`;
  return {
    text: `${header}\n${body}\n</untrusted_page>`,
    refs: refs.filter((r) => kept.has(r.ref)),
    truncated,
  };
}
