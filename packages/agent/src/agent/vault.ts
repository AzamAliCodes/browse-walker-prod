import type { Config } from "../config.js";
import { VAULT_REF } from "./tools.js";

export class VaultError extends Error {
  override name = "VaultError";
}

const SECRET_KEY = /pass(word)?|secret|token_secret|api_key/i;

/**
 * Test-data vault. The model refers to values as {{test.key}} and never sees them. Values come from
 * config.test_data, either literals (which may use {{run_id}}) or { env: NAME } references.
 */
export class Vault {
  private readonly values = new Map<string, string>();
  private readonly secretValues = new Set<string>();
  private readonly scopes = new Map<string, string[]>();
  private readonly secretKeys = new Set<string>();

  constructor(testData: Config["test_data"], runId: string, env: NodeJS.ProcessEnv = process.env) {
    for (const [key, spec] of Object.entries(testData)) {
      let value: string | undefined;
      // Password-like keys are always secret. Env values are secret unless marked `secret: false` (a username).
      let secret = SECRET_KEY.test(key);
      if (typeof spec === "string") value = spec.replaceAll("{{run_id}}", runId);
      else if ("env" in spec) {
        value = env[spec.env] ?? spec.default;
        secret = secret || spec.secret !== false;
      } else {
        value = spec.value.replaceAll("{{run_id}}", runId);
        secret = secret || spec.secret === true;
      }
      if (value === undefined) continue;
      this.values.set(key, value);
      if (typeof spec !== "string" && spec.sites) this.scopes.set(key, spec.sites);
      if (secret) {
        this.secretValues.add(value);
        this.secretKeys.add(key);
      }
    }
  }

  /** For {{test.key}}: the sites the value may be typed into (undefined means anywhere) and whether it is secret. */
  scopeOf(ref: string): { key: string; sites?: string[]; secret: boolean } | undefined {
    if (!this.isRef(ref)) return undefined;
    const key = ref.slice("{{test.".length, -2);
    if (!this.values.has(key)) return undefined;
    return { key, sites: this.scopes.get(key), secret: this.secretKeys.has(key) };
  }

  keys(): string[] {
    return [...this.values.keys()];
  }

  /** Every resolved value, used to mask fields typed from the vault in screenshots. */
  allValues(): string[] {
    return [...this.values.values()];
  }

  isRef(s: string): boolean {
    return VAULT_REF.test(s);
  }

  /** Resolves {{test.key}}. Anything else is refused: raw strings never reach a form field. */
  resolve(ref: string): string {
    if (!this.isRef(ref)) throw new VaultError(`"${ref}" is not a vault reference. Use {{test.<key>}}; known keys: ${this.keys().join(", ")}`);
    const key = ref.slice("{{test.".length, -2);
    const v = this.values.get(key);
    if (v === undefined) throw new VaultError(`Unknown vault key "${key}". Known keys: ${this.keys().join(", ")}`);
    return v;
  }

  /** Replaces every {{test.key}} inside a longer string, e.g. an expect text. */
  interpolate(s: string): string {
    return s.replace(/\{\{test\.[a-z_]+\}\}/g, (m) => this.resolve(m));
  }

  /** Values that must never appear in traces, reports or prompts. */
  secrets(): string[] {
    return [...this.secretValues].filter((v) => v.length >= 4);
  }
}
