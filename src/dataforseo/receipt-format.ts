import { createHash } from "node:crypto";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export function canonical(value: Json): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(",")}}`;
}
export const fingerprint = (value: Json) =>
  createHash("sha256").update(canonical(value)).digest("hex");
export const bodyFingerprint = (value: Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
function postgresText(value: string): boolean {
  return (
    !value.includes("\u0000") &&
    !/[\uD800-\uDFFF]/.test(
      value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""),
    )
  );
}
export function assertJson(value: unknown, depth = 0): asserts value is Json {
  if (depth > 40) throw new Error("Request JSON nesting limit exceeded");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string" && postgresText(value)) return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    value.forEach((v) => assertJson(v, depth + 1));
    return;
  }
  if (
    value &&
    typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    for (const [k, v] of Object.entries(value)) {
      if (!postgresText(k)) throw new Error("Invalid JSON key");
      assertJson(v, depth + 1);
    }
    return;
  }
  throw new Error(
    "Request must contain finite plain JSON without NUL characters",
  );
}
/** Expand a provider's decimal lexeme without any floating-point conversion. */
export function decimalUsd(raw: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!m || raw.length > 120) throw new Error("Invalid decimal provider cost");
  const exponent = Number(m[4] ?? 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 30)
    throw new Error("Provider cost exponent is out of range");
  const digits = (m[2]! + (m[3] ?? "")).replace(/^0+/, "") || "0";
  if (m[1] && digits !== "0") throw new Error("Negative provider cost");
  let scale = (m[3]?.length ?? 0) - exponent;
  let result: string;
  if (scale <= 0) result = digits + "0".repeat(-scale);
  else {
    const padded = digits.padStart(scale + 1, "0");
    result = padded.slice(0, -scale) + "." + padded.slice(-scale);
  }
  return (
    result
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "")
      .replace(/^0+(?=\d)/, "") || "0"
  );
}
export type CostEvidence = {
  envelopeLexeme: string | null;
  taskLexemes: Array<string | null>;
  source: "envelope" | "task" | null;
  exactUsd: string | null;
  issue: string | null;
};
/** JSON.parse validates shape; this scanner retains cost number token text exactly. */
export function costEvidence(text: string): CostEvidence {
  const parsed = JSON.parse(text);
  let pos = 0;
  const found = new Map<string, string | null>();
  const whitespace = () => {
    while (/\s/.test(text[pos] ?? "") && pos < text.length) pos++;
  };
  const stringToken = () => {
    const start = pos++;
    while (pos < text.length) {
      if (text[pos] === "\\") {
        pos += 2;
        continue;
      }
      if (text[pos++] === '"') break;
    }
    return text.slice(start, pos);
  };
  const scan = (path: string[], depth = 0): void => {
    if (depth > 100)
      throw new Error("Provider response nesting limit exceeded");
    whitespace();
    const start = pos;
    if (text[pos] === "{") {
      pos++;
      whitespace();
      if (text[pos] === "}") {
        pos++;
        return;
      }
      const keys = new Set<string>();
      while (pos < text.length) {
        whitespace();
        const key = JSON.parse(stringToken()) as string;
        if (keys.has(key)) throw new Error("Duplicate provider JSON member");
        keys.add(key);
        whitespace();
        pos++;
        scan([...path, key], depth + 1);
        whitespace();
        if (text[pos++] === "}") break;
      }
      return;
    }
    if (text[pos] === "[") {
      pos++;
      whitespace();
      if (text[pos] === "]") {
        pos++;
        return;
      }
      let i = 0;
      while (pos < text.length) {
        scan([...path, String(i++)], depth + 1);
        whitespace();
        if (text[pos++] === "]") break;
      }
      return;
    }
    let token: string;
    if (text[pos] === '"') token = stringToken();
    else {
      while (pos < text.length && !/[\s,}\]]/.test(text[pos]!)) pos++;
      token = text.slice(start, pos);
    }
    const key =
      path.length === 1 && path[0] === "cost"
        ? "envelope"
        : path.length === 3 &&
            path[0] === "tasks" &&
            /^\d+$/.test(path[1]!) &&
            path[2] === "cost" &&
            Array.isArray(parsed?.tasks)
          ? `task:${path[1]}`
          : null;
    if (key !== null) {
      if (found.has(key)) throw new Error("Duplicate provider cost member");
      found.set(
        key,
        token === "null"
          ? null
          : token.startsWith('"')
            ? JSON.parse(token)
            : token,
      );
    }
  };
  scan([]);
  // PostgreSQL jsonb rejects NUL/unpaired surrogates even though JSON.parse
  // accepts them. Raw bytes retain these tokens; metadata must remain writable.
  const safe = (value: string | null) =>
    value !== null && postgresText(value) ? value : null;
  const envelopeLexeme = safe(found.get("envelope") ?? null);
  const taskLexemes = [...found.entries()]
    .filter(([k]) => k.startsWith("task:"))
    .sort(([a], [b]) => Number(a.slice(5)) - Number(b.slice(5)))
    .map(([, v]) => safe(v));
  const unsafeEnvelope =
    found.get("envelope") != null && envelopeLexeme === null;
  const unsafeToken = [...found.values()].some(
    (v) => v !== null && !postgresText(v),
  );
  const result: CostEvidence = {
    envelopeLexeme,
    taskLexemes,
    source: null,
    exactUsd: null,
    issue: unsafeToken
      ? "Unsafe Unicode cost token omitted from metadata; original bytes retained"
      : null,
  };
  let envelope: string | null = null,
    envelopeInvalid = unsafeEnvelope;
  try {
    envelope = envelopeLexeme === null ? null : decimalUsd(envelopeLexeme);
  } catch {
    envelopeInvalid = true;
    result.issue = "Envelope cost is malformed or negative";
  }
  const tasks = taskLexemes.map((v) => {
    try {
      return v === null ? null : decimalUsd(v);
    } catch {
      result.issue = "Task cost is malformed or negative";
      return null;
    }
  });
  if (envelope !== null) {
    result.exactUsd = envelope;
    result.source = "envelope";
  } else if (
    !envelopeInvalid &&
    Array.isArray(parsed?.tasks) &&
    parsed.tasks.length === 1 &&
    found.has("task:0") &&
    tasks.length === 1 &&
    tasks[0] !== null
  ) {
    result.exactUsd = tasks[0]!;
    result.source = "task";
  } else result.issue ??= "Provider did not report a usable unambiguous cost";
  if (
    envelope !== null &&
    tasks.length === 1 &&
    tasks[0] !== null &&
    envelope !== tasks[0]
  )
    result.issue =
      "Envelope and task reported different costs; envelope total retained without double counting";
  return result;
}
export type Receipt = {
  version: 1;
  status: "succeeded" | "provider-error" | "uncertain" | "not-dispatched";
  reason: string;
  operationId: string;
  httpStatus: number | null;
  envelopeStatus: number | null;
  taskStatus: number | null;
  providerTaskId: string | null;
  costUsdExact: string | null;
  chargeState: "reported" | "unknown" | "not-dispatched";
  costEvidence: CostEvidence | null;
};
export function parseReceipt(
  operationId: string,
  httpStatus: number,
  body: Uint8Array,
): Receipt {
  const receipt: Receipt = {
    version: 1,
    status: "uncertain",
    reason: "Provider response was not a valid single-task envelope",
    operationId,
    httpStatus,
    envelopeStatus: null,
    taskStatus: null,
    providerTaskId: null,
    costUsdExact: null,
    chargeState: "unknown",
    costEvidence: null,
  };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    const json = JSON.parse(text);
    receipt.costEvidence = costEvidence(text);
    receipt.costUsdExact = receipt.costEvidence.exactUsd;
    receipt.chargeState =
      receipt.costUsdExact === null ? "unknown" : "reported";
    receipt.envelopeStatus = Number.isSafeInteger(json?.status_code)
      ? json.status_code
      : null;
    const t =
      Array.isArray(json?.tasks) && json.tasks.length === 1
        ? json.tasks[0]
        : null;
    receipt.taskStatus = Number.isSafeInteger(t?.status_code)
      ? t.status_code
      : null;
    receipt.providerTaskId =
      typeof t?.id === "string" && postgresText(t.id) ? t.id : null;
    if (httpStatus < 200 || httpStatus >= 300) {
      receipt.status = "provider-error";
      receipt.reason = `Provider HTTP ${httpStatus}`;
    } else if (
      receipt.envelopeStatus !== null &&
      receipt.envelopeStatus !== 20000
    ) {
      receipt.status = "provider-error";
      receipt.reason = `Provider envelope status ${receipt.envelopeStatus}`;
    } else if (
      receipt.envelopeStatus === 20000 &&
      receipt.taskStatus !== null &&
      receipt.taskStatus !== 20000
    ) {
      receipt.status = "provider-error";
      receipt.reason = `Provider task status ${receipt.taskStatus}`;
    } else if (
      receipt.envelopeStatus === 20000 &&
      receipt.taskStatus === 20000 &&
      Array.isArray(t.result)
    ) {
      receipt.status =
        receipt.costUsdExact === null ? "uncertain" : "succeeded";
      receipt.reason =
        receipt.costUsdExact === null
          ? "Provider result received but cost is unknown"
          : "Provider response and task succeeded";
    }
  } catch {
    receipt.reason =
      "Provider response is invalid JSON/UTF-8 or contains ambiguous cost members";
  }
  return receipt;
}
