import { describe, expect, it } from "vitest";
import {
  parseBacklinkSummary,
  parseDomainIntersection,
  parseKeywordVolumes,
  parseReferringDomains,
} from "../src/dataforseo/typed-facts.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const success = (result: unknown) => ({
  status_code: 20000,
  tasks: [{ status_code: 20000, result }],
});
const volume = (rows: unknown[], requested = ["test keyword", "not returned"]) => {
  const envelope = success(rows);
  return parseKeywordVolumes(envelope, bytes(JSON.stringify(envelope)), requested);
};
const rawVolume = (rows: string, extra = "") => {
  const raw = `{"status_code":20000,${extra}"tasks":[{"status_code":20000,"result":${rows}}]}`;
  return parseKeywordVolumes(JSON.parse(raw), bytes(raw), ["test keyword"]);
};
const referring = (items: unknown, extra = {}) =>
  parseReferringDomains(success([{ items, ...extra }]), "Target.Example");
const intersection = (items: unknown, extra = {}) =>
  parseDomainIntersection(success([{ items, ...extra }]));

describe("strict keyword volume facts", () => {
  it("normalizes returned queries, retains null versus zero, and never fabricates missing rows", () => {
    expect(volume([{ keyword: "  TEST\t Keyword  " }])).toEqual([{
      keyword: "test keyword", searchVolume: null, competitionLabel: null,
      competitionIndex: null, competitionIndexRaw: null,
      lowBidUsd: null, highBidUsd: null, cpcUsd: null, monthly: null,
    }]);
    expect(volume([{
      keyword: "test keyword", search_volume: 0, competition: "LOW", competition_index: 0,
      low_top_of_page_bid: 0, high_top_of_page_bid: null, monthly_searches: [],
    }])).toEqual([{
      keyword: "test keyword", searchVolume: 0, competitionLabel: "LOW",
      competitionIndex: 0, competitionIndexRaw: 0,
      lowBidUsd: "0", highBidUsd: null, cpcUsd: null, monthly: [],
    }]);
    expect(volume([])).toEqual([]);
    expect(volume([{ keyword: "test keyword", monthly_searches: null }])[0].monthly).toBeNull();
  });
  it('preserves exact CPC including sub-cent/scientific amounts without rounding into bids',()=>{
    expect(rawVolume('[{"keyword":"test keyword","cpc":0.1234567890123456789001}]')[0].cpcUsd).toBe('0.1234567890123456789001');
    expect(rawVolume('[{"keyword":"test keyword","cpc":1e-6}]')[0].cpcUsd).toBe('0.000001');
    expect(volume([{keyword:'test keyword',cpc:0}])[0].cpcUsd).toBe('0');
  });
  it("canonicalizes provider competition and retains monthly order and unknown volumes", () => {
    expect(volume([{
      keyword: "test keyword", competition_index: 73,
      monthly_searches: [
        { year: 2024, month: 12, search_volume: 0 },
        { year: 2024, month: 11 },
        { year: 2024, month: 10, search_volume: null },
      ],
    }])[0]).toMatchObject({
      competitionIndex: 0.73, competitionIndexRaw: 73,
      monthly: [
        { year: 2024, month: 12, volume: 0 },
        { year: 2024, month: 11, volume: null },
        { year: 2024, month: 10, volume: null },
      ],
    });
    expect(volume([{ keyword: "test keyword", competition_index: 100 }])[0].competitionIndex).toBe(1);
  });
  it("retains decimal and scientific money lexemes, not rounded Number renderings", () => {
    expect(rawVolume(`[{"keyword":"test keyword",
      "low_top_of_page_bid":12345678901234567890.1234567890123456789,
      "high_top_of_page_bid":1.234567890123456789e-12}]`)[0]).toMatchObject({
      lowBidUsd: "12345678901234567890.1234567890123456789",
      highBidUsd: "0.000000000001234567890123456789",
    });
    expect(rawVolume('[{"keyword":"test keyword","low_top_of_page_bid":-0,"high_top_of_page_bid":1e3}]')[0])
      .toMatchObject({ lowBidUsd: "0", highBidUsd: "1000" });
  });
  it("binds bid lexemes to each true result index", () => {
    const raw = `{"status_code":20000,"tasks":[{"status_code":20000,"result":[
      {"keyword":"one","low_top_of_page_bid":0.123456789012345678901},
      {"keyword":"two","low_top_of_page_bid":9.876543210987654321e-8}
    ]}]}`;
    expect(parseKeywordVolumes(JSON.parse(raw), bytes(raw), ["one", "two"]).map((r) => r.lowBidUsd))
      .toEqual(["0.123456789012345678901", "0.00000009876543210987654321"]);
  });
  it("cannot confuse slash-containing keys, escaped keys, nested fields, or string indexes with true paths", () => {
    expect(rawVolume(
      `[{"keyword":"test keyword","low_top_of_page_bid":0.1234567890123456789,
        "nested":{"low_top_of_page_bid":9},"high_top_of_page_bid/extra":2}]`,
      '"tasks/0/result/0/low_top_of_page_bid":77,"tasks/0/result/0":{"low_top_of_page_bid":88},',
    )[0]).toMatchObject({ lowBidUsd: "0.1234567890123456789", highBidUsd: null });
    expect(rawVolume('[{"keyword":"test keyword","low_top_of_page_b\\u0069d":1.234567890123456789}]')[0].lowBidUsd)
      .toBe("1.234567890123456789");
    const fake = { status_code: 20000, tasks: { "0": { status_code: 20000, result: [] } } };
    expect(() => parseKeywordVolumes(fake, bytes(JSON.stringify(fake)), [])).toThrow();
  });
  it("rejects duplicate JSON members, even escaped or irrelevant members", () => {
    for (const rows of [
      '[{"keyword":"test keyword","low_top_of_page_bid":1,"low_top_of_page_bid":2}]',
      '[{"keyword":"test keyword","keyword":"test keyword"}]',
      '[{"keyword":"test keyword","low_top_of_page_bid":1,"low_top_of_page_b\\u0069d":2}]',
      '[{"keyword":"test keyword","extra":{"x":1,"x":2}}]',
    ]) expect(() => rawVolume(rows)).toThrow(/duplicate/i);
  });
  it("rejects a raw/envelope mismatch, malformed JSON, and invalid UTF-8", () => {
    const envelope = success([{ keyword: "test keyword", low_top_of_page_bid: 1 }]);
    expect(() => parseKeywordVolumes(envelope, bytes(JSON.stringify(success([]))), ["test keyword"])).toThrow(/mismatch/);
    expect(() => parseKeywordVolumes(envelope, bytes("{oops"), ["test keyword"])).toThrow();
    expect(() => parseKeywordVolumes(envelope, new Uint8Array([0xff]), ["test keyword"])).toThrow();
  });
  it("rejects unknown or duplicate returned queries", () => {
    expect(() => volume([{ keyword: "unknown" }])).toThrow(/unexpected/);
    expect(() => volume([{ keyword: "test keyword" }, { keyword: " TEST   KEYWORD " }])).toThrow(/duplicate/);
  });
  it.each([
    null, [], "test keyword", {}, { keyword: "" }, { keyword: 12 },
    { keyword: "test keyword", search_volume: "0" },
    { keyword: "test keyword", search_volume: -1 },
    { keyword: "test keyword", search_volume: 0.5 },
    { keyword: "test keyword", search_volume: Number.MAX_SAFE_INTEGER + 1 },
    { keyword: "test keyword", competition: 0 },
    { keyword: "test keyword", competition_index: 101 },
    { keyword: "test keyword", competition_index: -1 },
    { keyword: "test keyword", competition_index: 0.5 },
    { keyword: "test keyword", monthly_searches: {} },
    { keyword: "test keyword", monthly_searches: [null] },
    { keyword: "test keyword", monthly_searches: [{ year: 2024, month: 0 }] },
    { keyword: "test keyword", monthly_searches: [{ year: 2024, month: 13 }] },
    { keyword: "test keyword", monthly_searches: [{ year: 0, month: 1 }] },
    { keyword: "test keyword", monthly_searches: [{ year: 2024, month: 1, search_volume: "0" }] },
  ])("rejects malformed keyword row %j", (row) => {
    expect(() => volume([row])).toThrow();
  });
  it.each(['"1.23"', '"NaN"', "-0.01", "-1e-400", "1e100", "true", "{}", "[]"])(
    "rejects invalid money token %s", (token) => {
      expect(() => rawVolume(`[{"keyword":"test keyword","low_top_of_page_bid":${token}}]`)).toThrow();
    },
  );
});

describe("backlink summary facts", () => {
  it("requires explicit primary counts and preserves unknowns and >int4 counts", () => {
    expect(parseBacklinkSummary(success([{ backlinks: 4_000_000_000, referring_domains: 0 }]), "Target.Example"))
      .toEqual({
        target: "target.example", backlinks: 4_000_000_000, referringDomains: 0,
        referringMainDomains: null, brokenBacklinks: null, rank: null, spamScore: null,
      });
    expect(parseBacklinkSummary(success([{
      backlinks: 0, referring_domains: 0, referring_main_domains: 0,
      broken_backlinks: 0, rank: 0, backlinks_spam_score: 0,
    }]), "target.example")).toMatchObject({
      referringMainDomains: 0, brokenBacklinks: 0, rank: 0, spamScore: 0,
    });
  });
  it.each([
    {}, { backlinks: 0 }, { backlinks: null, referring_domains: 0 },
    { backlinks: "0", referring_domains: 0 }, { backlinks: -1, referring_domains: 0 },
    { backlinks: 0.1, referring_domains: 0 },
    { backlinks: Number.MAX_SAFE_INTEGER + 1, referring_domains: 0 },
    { backlinks: 0, referring_domains: false },
    { backlinks: 0, referring_domains: 0, rank: 1001 },
    { backlinks: 0, referring_domains: 0, backlinks_spam_score: 101 },
    { backlinks: 0, referring_domains: 0, broken_backlinks: "0" },
  ])("rejects missing or invalid summary metrics %j", (row) => {
    expect(() => parseBacklinkSummary(success([row]), "target.example")).toThrow();
  });
  it.each([[], [null], [[]], [{}, {}]])("requires exactly one summary object: %j", (rows) => {
    expect(() => parseBacklinkSummary(success(rows), "target.example")).toThrow();
  });
});

describe("referring domain facts", () => {
  it("canonicalizes domains without stripping www, and leaves absent metrics unknown", () => {
    expect(referring([{ domain: " WWW.Source.Example " }])).toEqual([{
      domain: "www.source.example", target: "target.example", rank: null,
      backlinks: null, dofollowBacklinks: null, firstSeen: null, lastSeen: null, spamScore: null,
    }]);
    expect(referring([{
      domain: "source.example", rank: 0, backlinks: 4_000_000_000,
      dofollow_backlinks: 0, backlinks_spam_score: 0,
    }])[0]).toMatchObject({ rank: 0, backlinks: 4_000_000_000, dofollowBacklinks: 0, spamScore: 0 });
  });
  it("accepts numeric dofollow only as fallback, keeps explicit null, and checks conflicts", () => {
    expect(referring([{ domain: "a.example", dofollow: 12 }])[0].dofollowBacklinks).toBe(12);
    expect(referring([{ domain: "a.example", dofollow_backlinks: 0, dofollow: 0 }])[0].dofollowBacklinks).toBe(0);
    expect(referring([{ domain: "a.example", dofollow_backlinks: null, dofollow: 12 }])[0].dofollowBacklinks).toBeNull();
    expect(() => referring([{ domain: "a.example", dofollow_backlinks: 1, dofollow: 2 }])).toThrow(/conflict/);
    expect(() => referring([{ domain: "a.example", dofollow: true }])).toThrow();
    expect(() => referring([{ domain: "a.example", dofollow_backlinks: "0" }])).toThrow();
  });
  it.each([
    "2024-02-29", "2000-02-29", "2024-02-29 23:59:59 +00:00",
    "2024-02-29T23:59:59.1234567890123456789Z", "2024-02-29T00:00:00-10:30",
    "2024-02-29 23:59:59.999999999999999999 +05:30",
  ])("preserves the exact valid source date/time %s", (date) => {
    expect(referring([{ domain: "a.example", first_seen: date, last_seen: date }])[0])
      .toMatchObject({ firstSeen: date, lastSeen: date });
  });
  it.each([
    "2023-02-29", "1900-02-29", "2024-04-31", "2024-13-01", "2024-00-01",
    "2024-01-00", "0000-01-01", "2024-01-01garbage", "2024-01-01T24:00:00Z",
    "2024-01-01 01:60:00", "2024-01-01 01:00:60", "2024-01-01T00:00:00+24:00",
    "2024-01-01T00:00:00+00:60", "", 1700000000, false,
  ])("rejects invalid date/time without JS Date rollover: %j", (date) => {
    expect(() => referring([{ domain: "a.example", first_seen: date }])).toThrow();
    expect(() => referring([{ domain: "a.example", last_seen: date }])).toThrow();
  });
  it.each([
    null, [], {}, { domain: 1 }, { domain: "" }, { domain: "https://a.example" },
    { domain: "a.example/path" }, { domain: "a..example" }, { domain: "a.example", backlinks: "0" },
    { domain: "a.example", rank: -1 }, { domain: "a.example", backlinks_spam_score: 101 },
  ])("rejects malformed referring rows %j", (row) => {
    expect(() => referring([row])).toThrow();
  });
  it("rejects duplicate canonical domains", () => {
    expect(() => referring([{ domain: "A.Example" }, { domain: " a.example " }])).toThrow(/duplicate/);
  });
});

describe("domain intersection facts from real per-target response shape", () => {
  const row = {
    // This is NOT the referring domain. Each explicit per-target entry supplies it.
    domain: "irrelevant-root.example",
    domain_intersection: {
      "1": { target: "Source.Example", backlinks: 3_000_000_000, rank: 72, backlinks_spam_score: 9 },
      "3": { target: "source.example", backlinks: 2_000_000_000, rank: 42, backlinks_spam_score: 0 },
    },
  };
  it("uses agreeing entry.target domains, explicit link keys, sum, and minimum scores", () => {
    expect(intersection([row], { total_count: 100, items_count: 1 })).toEqual({
      total: 100,
      items: [{ domain: "source.example", competitorsLinked: 2, backlinks: 5_000_000_000, rank: 42, spamScore: 0 }],
    });
  });
  it("does not invent total_count or sum missing backlinks as zero", () => {
    expect(intersection([{
      domain_intersection: {
        "1": { target: "a.example", rank: null, backlinks_spam_score: 10 },
        "2": { target: "a.example", backlinks: 0, rank: 0 },
      },
    }])).toEqual({
      total: null,
      items: [{ domain: "a.example", competitorsLinked: 2, backlinks: null, rank: 0, spamScore: 10 }],
    });
    expect(intersection([{ domain_intersection: { "9": { target: "a.example", backlinks: 0 } } }]).items[0])
      .toMatchObject({ competitorsLinked: 1, backlinks: 0, rank: null, spamScore: null });
    expect(intersection([], { total_count: null })).toEqual({ total: null, items: [] });
  });
  it.each([
    {}, { domain: "a.example", intersections: { "1": { target: "a.example" } } },
    { domain_intersection: {} }, { domain_intersection: [] },
    { domain_intersection: { "1": null } },
    { domain_intersection: { "1": { target: "a.example" }, "2": { target: "b.example" } } },
    { domain_intersection: { "1": { target: 1 } } },
    { domain_intersection: { "1": { target: "a.example", backlinks: "0" } } },
    { domain_intersection: { "1": { target: "a.example", rank: 1001 } } },
    { domain_intersection: { "1": { target: "a.example", backlinks_spam_score: -1 } } },
    { domain_intersection: {
      "1": { target: "a.example", backlinks: Number.MAX_SAFE_INTEGER },
      "2": { target: "a.example", backlinks: 1 },
    } },
  ])("rejects malformed or ambiguous per-target facts %j", (item) => {
    expect(() => intersection([item])).toThrow();
  });
  it("rejects duplicate domains and invalid totals", () => {
    expect(() => intersection([row, row])).toThrow(/duplicate/);
    for (const total_count of [-1, "1", 0.5, Number.MAX_SAFE_INTEGER + 1, 0])
      expect(() => intersection([row], { total_count })).toThrow();
  });
});

describe("shared strict shape and text guards", () => {
  const parsers = [
    (value: unknown) => parseKeywordVolumes(value, bytes(JSON.stringify(value)), []),
    (value: unknown) => parseBacklinkSummary(value, "target.example"),
    (value: unknown) => parseReferringDomains(value, "target.example"),
    (value: unknown) => parseDomainIntersection(value),
  ];
  it.each([
    null, [], {}, { status_code: "20000", tasks: [] },
    { status_code: 40000, tasks: [{ status_code: 20000, result: [] }] },
    { status_code: 20000, tasks: [] },
    { status_code: 20000, tasks: [null] },
    { status_code: 20000, tasks: [{ status_code: 20000, result: [] }, { status_code: 20000, result: [] }] },
    { status_code: 20000, tasks: [{ status_code: 40000, result: [] }] },
    { status_code: 20000, tasks: [{ status_code: "20000", result: [] }] },
    { status_code: 20000, tasks: [{ result: [] }] },
    { status_code: 20000, tasks: [{ status_code: 20000 }] },
    success(null), success({}),
  ])("rejects malformed/failed envelopes in every parser: %j", (envelope) => {
    for (const parse of parsers) expect(() => parse(envelope)).toThrow();
  });
  it("accepts certified empty lists, including null only with explicit items_count=0", () => {
    expect(referring([])).toEqual([]);
    expect(referring(null, { items_count: 0 })).toEqual([]);
    expect(intersection([])).toEqual({ total: null, items: [] });
    expect(intersection(null, { items_count: 0, total_count: 0 })).toEqual({ total: 0, items: [] });
  });
  it.each([
    {}, { items_count: 0 }, { items: null }, { items: null, items_count: "0" },
    { items: null, items_count: 1 }, { items: {} },
    { items: [], items_count: 1 }, { items: [], items_count: null },
    { items: [], items_count: -1 }, { items: [], items_count: "0" },
    { items: [], items_count: 0.5 },
  ])("does not silently certify unknown list shapes as empty: %j", (result) => {
    expect(() => parseReferringDomains(success([result]), "target.example")).toThrow();
    expect(() => parseDomainIntersection(success([result]))).toThrow();
  });
  it("checks populated items_count and single-object result requirements", () => {
    expect(() => referring([{ domain: "a.example" }], { items_count: 0 })).toThrow();
    expect(() => intersection([{ domain_intersection: { "1": { target: "a.example" } } }], { items_count: 2 })).toThrow();
    for (const result of [[], [null], [[], {}], [{ items: [] }, { items: [] }]]) {
      expect(() => parseReferringDomains(success(result), "target.example")).toThrow();
      expect(() => parseDomainIntersection(success(result))).toThrow();
    }
  });
  it.each(["\u0000", "\uD800", "\uDC00", "\uD800x\uDC00"])(
    "rejects PostgreSQL-unsafe strings in all emitted string positions: %j", (bad) => {
      expect(() => volume([{ keyword: `test${bad}keyword` }])).toThrow();
      expect(() => volume([{ keyword: "test keyword", competition: bad }])).toThrow();
      expect(() => volume([], [bad])).toThrow();
      expect(() => parseBacklinkSummary(success([{ backlinks: 0, referring_domains: 0 }]), bad)).toThrow();
      expect(() => referring([{ domain: `a${bad}.example` }])).toThrow();
      expect(() => parseReferringDomains(success([{ items: [] }]), bad)).toThrow();
      expect(() => referring([{ domain: "a.example", first_seen: bad }])).toThrow();
      expect(() => referring([{ domain: "a.example", last_seen: bad }])).toThrow();
      expect(() => intersection([{ domain_intersection: { "1": { target: bad } } }])).toThrow();
      expect(() => intersection([{ domain_intersection: { [bad]: { target: "a.example" } } }])).toThrow();
    },
  );
  it("accepts paired Unicode surrogates in valid keyword text", () => {
    expect(volume([{ keyword: "test 😀 keyword" }], ["test 😀 keyword"])[0].keyword).toBe("test 😀 keyword");
  });
});
