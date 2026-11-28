import fs from "node:fs";
import AdmZip from "adm-zip";

export const REDACTED = "[redacted]";

/**
 * Replaces secret values (vault env values and passwords) everywhere they could appear in a trace:
 * as raw text, URL-encoded (query strings, form posts) and form-encoded with + for spaces.
 */
export class Redactor {
  private readonly secrets = new Set<string>();

  constructor(initial: Iterable<string> = []) {
    this.add(initial);
  }

  add(values: Iterable<string>): void {
    for (const v of values) if (v && v.length >= 4) this.secrets.add(v);
  }

  /** Every spelling of every secret, longest first so a longer secret is not half-replaced by a shorter one. */
  forms(): string[] {
    const out = new Set<string>();
    for (const s of this.secrets) {
      out.add(s);
      out.add(encodeURIComponent(s));
      out.add(encodeURIComponent(s).replace(/%20/g, "+"));
      out.add(JSON.stringify(s).slice(1, -1));
    }
    return [...out].sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    let out = text;
    for (const f of this.forms()) if (f) out = out.split(f).join(REDACTED);
    return out;
  }

  /** Deep-redacts a JSON-able value. */
  redactValue<T>(v: T): T {
    return JSON.parse(this.redact(JSON.stringify(v))) as T;
  }

  /**
   * Rewrites a Playwright trace zip with every secret replaced in every non-image entry
   * (action params, DOM snapshots, network bodies). Returns how many entries changed.
   */
  redactZip(file: string): number {
    if (!fs.existsSync(file) || !this.secrets.size) return 0;
    const zip = new AdmZip(file);
    let changed = 0;
    const forms = this.forms().map((f) => Buffer.from(f, "utf8"));
    for (const e of zip.getEntries()) {
      if (e.isDirectory || /\.(png|jpe?g|webp|gif)$/i.test(e.entryName)) continue;
      const data = e.getData();
      if (!forms.some((f) => data.includes(f))) continue;
      zip.updateFile(e, Buffer.from(this.redact(data.toString("utf8")), "utf8"));
      changed++;
    }
    if (changed) zip.writeZip(file);
    return changed;
  }
}
