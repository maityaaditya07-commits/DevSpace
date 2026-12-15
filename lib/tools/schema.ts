// A small JSON Schema subset for tool inputs and outputs, with a validator. Enough for tools; no dependency.

export type Schema = {
  type: "object" | "string" | "number" | "integer" | "boolean" | "array";
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean; // objects: false by default (unknown fields are errors)
  items?: Schema;
  enum?: (string | number)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
};

/** Errors as readable sentences for the model ("path: must be a string"). Empty when valid. */
export function validate(schema: Schema, value: unknown, at = "input"): string[] {
  const errors: string[] = [];
  const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  switch (schema.type) {
    case "object": {
      if (kind !== "object") return [`${at} must be an object`];
      const obj = value as Record<string, unknown>;
      for (const r of schema.required ?? []) if (obj[r] === undefined || obj[r] === null) errors.push(`${at}.${r} is required`);
      for (const [k, v] of Object.entries(obj)) {
        const sub = schema.properties?.[k];
        if (sub) {
          if (v !== undefined && v !== null) errors.push(...validate(sub, v, `${at}.${k}`));
        } else if (schema.additionalProperties !== true) errors.push(`${at}.${k} is not a known field`);
      }
      return errors;
    }
    case "string":
      if (kind !== "string") return [`${at} must be text`];
      if (schema.minLength !== undefined && (value as string).length < schema.minLength) errors.push(`${at} must be at least ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && (value as string).length > schema.maxLength) errors.push(`${at} must be at most ${schema.maxLength} characters`);
      break;
    case "number":
    case "integer":
      if (kind !== "number" || !Number.isFinite(value)) return [`${at} must be a number`];
      if (schema.type === "integer" && !Number.isInteger(value)) errors.push(`${at} must be a whole number`);
      if (schema.minimum !== undefined && (value as number) < schema.minimum) errors.push(`${at} must be at least ${schema.minimum}`);
      if (schema.maximum !== undefined && (value as number) > schema.maximum) errors.push(`${at} must be at most ${schema.maximum}`);
      break;
    case "boolean":
      if (kind !== "boolean") return [`${at} must be true or false`];
      break;
    case "array":
      if (kind !== "array") return [`${at} must be a list`];
      if (schema.maxItems !== undefined && (value as unknown[]).length > schema.maxItems) errors.push(`${at} may have at most ${schema.maxItems} items`);
      if (schema.items) (value as unknown[]).forEach((v, i) => errors.push(...validate(schema.items!, v, `${at}[${i}]`)));
      break;
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) errors.push(`${at} must be one of: ${schema.enum.join(", ")}`);
  return errors;
}

/** One line per field, for prompts: name: type (required) - description. */
export function describeInput(schema: Schema): string {
  return Object.entries(schema.properties ?? {})
    .map(([k, s]) => `${k}${schema.required?.includes(k) ? "" : "?"}: ${s.enum ? s.enum.map((e) => JSON.stringify(e)).join(" | ") : s.type}`)
    .join(", ");
}
