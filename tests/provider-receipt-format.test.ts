import { describe, expect, it } from "vitest";
import {
  costEvidence,
  decimalUsd,
  parseReceipt,
  fingerprint,
} from "../src/dataforseo/receipt-format.js";
const bytes = (value: string) => new TextEncoder().encode(value);
describe("exact private provider receipt parsing", () => {
  it.each([
    ["0.00000100", "0.000001"],
    ["1.2300e-6", "0.00000123"],
    ["0", "0"],
    ["-0", "0"],
    ["12345678901234567890.123456789", "12345678901234567890.123456789"],
    ["1e3", "1000"],
  ])("normalises %s without floating point", (raw, expected) => {
    expect(decimalUsd(raw)).toBe(expected);
  });
  it.each(["-0.01", "NaN", "Infinity", "1e100", ""])(
    "rejects invalid cost %j",
    (raw) => {
      expect(() => decimalUsd(raw)).toThrow();
    },
  );
  it("retains original numeric cost lexemes and envelope/task conflict without double counting", () => {
    expect(
      costEvidence(
        '{"cost":0.000000000000000000123,"tasks":[{"cost":0.000001}]}',
      ),
    ).toEqual({
      envelopeLexeme: "0.000000000000000000123",
      taskLexemes: ["0.000001"],
      source: "envelope",
      exactUsd: "0.000000000000000000123",
      issue: expect.stringContaining("different costs"),
    });
  });
  it("does not infer missing charge as zero, but preserves reported zero", () => {
    expect(costEvidence('{"tasks":[{}]}')).toMatchObject({
      exactUsd: null,
      source: null,
    });
    expect(costEvidence('{"cost":0,"tasks":[{"cost":0}]}')).toMatchObject({
      exactUsd: "0",
      source: "envelope",
    });
    expect(costEvidence('{"tasks":[{"cost":1e-6}]}')).toMatchObject({
      exactUsd: "0.000001",
      source: "task",
    });
  });
  it("preserves known envelope cost despite a malformed task cost", () => {
    expect(
      costEvidence('{"cost":0.01,"tasks":[{"cost":"NaN"}]}'),
    ).toMatchObject({
      exactUsd: "0.01",
      source: "envelope",
      issue: expect.stringContaining("malformed"),
    });
  });
  it.each([
    [
      200,
      '{"status_code":20000,"cost":0.000001,"tasks":[{"id":"task-one","status_code":40000,"cost":0.000001,"result":null}]}',
      "provider-error",
      "0.000001",
    ],
    [
      500,
      '{"cost":0.000002,"status_code":50000,"tasks":[]}',
      "provider-error",
      "0.000002",
    ],
    [
      200,
      '{"status_code":40000,"cost":0.000003,"tasks":[]}',
      "provider-error",
      "0.000003",
    ],
    [
      200,
      '{"status_code":20000,"tasks":[{"status_code":20000,"result":[]}]}',
      "uncertain",
      null,
    ],
  ])(
    "records failure and cost independently for HTTP %i",
    (status, body, outcome, cost) => {
      expect(parseReceipt("operation", status, bytes(body))).toMatchObject({
        status: outcome,
        costUsdExact: cost,
      });
    },
  );
  it.each([
    '{"status_code":20000,"cost":0,"cost":1,"tasks":[{"status_code":20000,"result":[]}]}',
    '{"status_code":20000,"cost":0,"tasks":[{"status_code":20000,"result":[]},{"status_code":20000,"result":[]}]}',
    "{not-json",
  ])(
    "rejects ambiguous provider envelopes without plausible empty results",
    (body) => {
      expect(parseReceipt("operation", 200, bytes(body)).status).toBe(
        "uncertain",
      );
    },
  );
  it("does not confuse a slash-containing root key with a real task cost", () => {
    const raw =
      '{"status_code":20000,"tasks/0/cost":0,"tasks":[{"status_code":20000,"result":[]}]}';
    expect(parseReceipt("operation", 200, bytes(raw))).toMatchObject({
      status: "uncertain",
      costUsdExact: null,
      chargeState: "unknown",
    });
    expect(costEvidence('{"tasks":[{"cost":0.01},{}]}').exactUsd).toBeNull();
  });
  it("canonical fingerprints distinguish Unicode keys but ignore object insertion order", () => {
    const a = { é: 1, "e\u0301": 2 },
      b = { "e\u0301": 2, é: 1 };
    expect(fingerprint(a)).toBe(fingerprint(b));
  });
  it("unsafe Unicode metadata cannot prevent durable raw-body storage", () => {
    const raw = JSON.stringify({
      status_code: 20000,
      cost: 0.01,
      tasks: [{ id: "\uD800", status_code: 20000, cost: "\u0000", result: [] }],
    });
    const parsed = parseReceipt("operation", 200, bytes(raw));
    expect(parsed).toMatchObject({
      status: "succeeded",
      costUsdExact: "0.01",
      providerTaskId: null,
      costEvidence: { taskLexemes: [null] },
    });
    expect(JSON.stringify(parsed)).not.toContain("\\ud800");
    expect(JSON.stringify(parsed)).not.toContain("\\u0000");
  });
  it("marks invalid UTF-8 uncertain while callers retain original bytes", () => {
    expect(
      parseReceipt("operation", 200, new Uint8Array([0xff, 0x00])).status,
    ).toBe("uncertain");
  });
});
