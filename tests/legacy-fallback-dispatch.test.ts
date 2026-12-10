import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { executeLegacyFallback, legacyFallbackMap, legacyReplacements, shouldUseLegacyFallback } from "../src/legacy/fallback-router.js";

// One deterministic handler so the deprecation notice can be proved payload-neutral.
vi.mock("../src/tools/fluent/sites.js", () => ({
  sitesListHandler: vi.fn(async () => ({ sentinel: "byte-exact", sites: [] })),
  sitesManageHandler: vi.fn(async () => ({ sentinel: "byte-exact", managed: true })),
  accountsManageHandler: vi.fn(async () => ({ sentinel: "byte-exact", accounts: [] })),
}));

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Tool names registered via registerTool(...) in src/index.ts.
 *
 * Read from source rather than hardcoded so the collision list below stays
 * accurate as tools are added or renamed.
 */
function registeredToolNames(): string[] {
  const src = readFileSync(join(__dirname, "../src/index.ts"), "utf8");
  return [...src.matchAll(/registerTool\(\s*"([^"]+)"/g)].map((m) => m[1]);
}

describe("legacy fallback dispatch order", () => {
  it("never lets a legacy shim shadow a registered tool", () => {
    for (const name of registeredToolNames()) {
      expect(
        shouldUseLegacyFallback(name, true),
        `legacy shim must not handle registered tool "${name}"`
      ).toBe(false);
    }
  });

  it("still resolves legacy-only aliases", () => {
    const registered = new Set(registeredToolNames());
    const legacyOnly = Object.keys(legacyFallbackMap).filter((n) => !registered.has(n));

    expect(legacyOnly.length).toBeGreaterThan(0);
    for (const name of legacyOnly) {
      expect(shouldUseLegacyFallback(name, false), `legacy alias "${name}" must resolve`).toBe(true);
    }
  });

  it("rejects names that are neither registered nor legacy", () => {
    expect(shouldUseLegacyFallback("definitely_not_a_tool", false)).toBe(false);
  });

  /**
   * These ten names were once both registered tools and legacy aliases. The
   * registered tool always won, so the aliases could never run — and the shims
   * that could have run took a different argument shape and had already caused
   * real regressions in 2.0.2:
   *
   *  - inspection_inspect read a singular `url` while the tool takes `urls`,
   *    sending `inspectionUrl: undefined` to Google;
   *  - analytics_query / sites_list / sitemaps_list / analytics_anomalies
   *    hardcoded `engine: "google"`, so every Bing request ran against Google.
   *
   * The inert entries were removed rather than kept as documentation; the names
   * remain registered tools, which is what actually serves them.
   */
  const RETIRED_INERT_ALIASES = [
    "analytics_anomalies",
    "analytics_query",
    "compare_engines",
    "indexing_status",
    "inspection_inspect",
    "pagespeed_analyze",
    "sitemaps_delete",
    "sitemaps_list",
    "sitemaps_submit",
    "sites_list",
  ];

  it("never carries an alias that collides with a registered tool", () => {
    const registered = new Set(registeredToolNames());
    const collisions = Object.keys(legacyFallbackMap).filter((name) => registered.has(name));
    expect(collisions, "an alias shadowed by a registered tool can never run and must not be kept").toEqual([]);
  });

  it("serves the retired colliding names as registered tools only", () => {
    const registered = new Set(registeredToolNames());
    for (const name of RETIRED_INERT_ALIASES) {
      expect(registered.has(name), `${name} must still be a registered tool`).toBe(true);
      expect(legacyFallbackMap[name], `${name} must no longer be a legacy alias`).toBeUndefined();
    }
  });

  it("removes sites_get, which answered a one-site request with the whole list", () => {
    expect(legacyFallbackMap["sites_get"]).toBeUndefined();
    expect(shouldUseLegacyFallback("sites_get", false)).toBe(false);
  });

  it("names a live registered replacement for every remaining deprecated alias", () => {
    const registered = new Set(registeredToolNames());
    for (const alias of Object.keys(legacyFallbackMap)) {
      const replacement = legacyReplacements[alias];
      expect(replacement, `${alias} must name a replacement tool`).toBeDefined();
      expect(
        registered.has(replacement!),
        `${alias} must point at a registered tool, not at "${replacement}" which does not exist`
      ).toBe(true);
    }
  });
});

describe("deprecation notice never changes a response payload", () => {
  it("logs one stderr line naming the replacement and returns byte-identical JSON", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line?: unknown) => {
      logged.push(String(line));
    });
    try {
      const result = await executeLegacyFallback("bing_sites_list", {});
      // The mocked handler returns a fixed object; the shim must pass it through
      // untouched. A notice appended to content[0].text would break JSON.parse here.
      expect(JSON.stringify(result)).toBe('{"sentinel":"byte-exact","sites":[]}');
    } finally {
      spy.mockRestore();
    }
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('DEPRECATED legacy tool "bing_sites_list"');
    expect(logged[0]).toContain('use "sites_list" instead');
  });

  it("stays silent for a name that is neither registered nor legacy", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line?: unknown) => {
      logged.push(String(line));
    });
    try {
      await expect(executeLegacyFallback("unknown_tool", {})).resolves.toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(logged).toEqual([]);
  });
});
