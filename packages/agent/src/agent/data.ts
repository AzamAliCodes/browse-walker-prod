import { Ajv } from "ajv";

const ajv = new Ajv({ allErrors: true, strict: false });

/** Why `data` does not satisfy the JSON Schema, in one line, or undefined when it does. A missing `data` fails any schema that needs it. */
export function checkData(schema: Record<string, unknown>, data: unknown): string | undefined {
  const validate = ajv.compile(schema);
  if (validate(data ?? null)) return undefined;
  const errors = (validate.errors ?? []).slice(0, 4).map((e: { instancePath: string; message?: string }) => `${e.instancePath || "data"} ${e.message}`);
  return data === undefined ? `no data was returned (${errors.join("; ")})` : errors.join("; ");
}

/** Throws a readable error when a schema file is not a valid JSON Schema, so a typo fails before the browser starts. */
export function assertSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new Error("the schema must be a JSON object");
  try {
    ajv.compile(schema as Record<string, unknown>);
  } catch (e) {
    throw new Error(`the schema is not a valid JSON Schema: ${(e as Error).message}`);
  }
  return schema as Record<string, unknown>;
}
