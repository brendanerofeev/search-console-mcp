#!/usr/bin/env node
import 'dotenv/config';
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as sites from "./google/tools/sites.js";
import * as sitemaps from "./google/tools/sitemaps.js";
import * as analytics from "./google/tools/analytics.js";
import * as inspection from "./google/tools/inspection.js";
import * as googleIndexing from "./google/tools/indexing.js";
import * as pagespeed from "./google/tools/pagespeed.js";
import * as seoInsights from "./google/tools/seo-insights.js";
import * as seoPrimitives from "./common/tools/seo-primitives.js";
import * as schemaValidator from "./common/tools/schema-validator.js";
import * as advancedAnalytics from "./google/tools/advanced-analytics.js";
import * as sitesHealth from "./google/tools/sites-health.js";
import * as bingSites from "./bing/tools/sites.js";
import * as bingSitemaps from "./bing/tools/sitemaps.js";
import * as bingAnalytics from "./bing/tools/analytics.js";
import * as bingKeywords from "./bing/tools/keywords.js";
import * as bingCrawl from "./bing/tools/crawl.js";
import * as bingUrlSubmission from "./bing/tools/url-submission.js";
import * as bingInspection from "./bing/tools/inspection.js";
import * as bingLinks from "./bing/tools/links.js";
import * as bingHealth from "./bing/tools/sites-health.js";
import * as bingSeoInsights from "./bing/tools/seo-insights.js";
import * as indexNow from "./bing/tools/index-now.js";
import * as bingAdvancedAnalytics from "./bing/tools/advanced-analytics.js";
import * as compareEnginesTool from "./common/tools/compare-engines/index.js";
import * as ga4Analytics from "./ga4/tools/analytics.js";
import * as ga4Realtime from "./ga4/tools/realtime.js";
import * as ga4Behavior from "./ga4/tools/behavior.js";
import * as ga4PageSpeed from "./ga4/tools/pagespeed.js";
import * as ga4GscComparator from "./common/tools/compare-engines/ga4-gsc-comparator.js";
import * as ga4GscBingComparator from "./common/tools/compare-engines/ga4-gsc-bing-comparator.js";
import * as ga4Properties from "./ga4/tools/properties.js";
import { loadConfig, removeAccount, updateAccount, AccountConfig } from './common/auth/config.js';
import { resolveAccount, normalizeWebsite } from './common/auth/resolver.js';
import { getSearchConsoleClient } from './google/client.js';
import { startSseServer } from "./transport/http.js";
import { registerMcpResources } from "./resources/index.js";
import { getBingClient } from './bing/client.js';
import { limitConcurrency } from './common/concurrency.js';
import {
  bingApiDocs,
  indexNowDocs,
  dimensionsDocs as bingDimensionsDocs,
  filtersDocs as bingFiltersDocs,
  searchTypesDocs as bingSearchTypesDocs,
  patternsDocs as bingPatternsDocs,
  algorithmUpdatesDocs as bingAlgorithmUpdatesDocs
} from "./bing/docs/index.js";
import { formatError } from "./common/errors.js";
import { existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { colors, printBoxHeader, printStatusLine } from './utils/ui.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { getStartedHandler, getStartedToolName, getStartedToolDescription, getStartedToolSchema } from "./common/tools/get-started.js";
import { registerPrompts } from "./prompts/index.js";
import { jsonToCsv } from "./common/utils/csv.js";
import { runDiagnostics } from "./common/diagnostics.js";
import { logger } from "./utils/logger.js";
import { createToolRegistrar, isCliRun, runCli } from "./utils/cli.js";
import * as sitesFluent from "./tools/fluent/sites.js";
import * as sitemapsFluent from "./tools/fluent/sitemaps.js";
import * as analyticsFluent from "./tools/fluent/analytics.js";
import * as genaiFluent from "./tools/fluent/genai.js";
import * as inspectionFluent from "./tools/fluent/inspection.js";
import * as indexingFluent from "./tools/fluent/indexing.js";
import * as seoFluent from "./tools/fluent/seo.js";
import * as healthFluent from "./tools/fluent/health.js";
import * as serpFluent from "./tools/fluent/serp.js";
import * as profilesFluent from "./tools/fluent/profiles.js";
import * as trackingFluent from "./tools/fluent/tracking.js";
import * as keywordsFluent from "./tools/fluent/keywords.js";
import * as businessFluent from "./tools/fluent/business.js";
import * as businessProfileSyncFluent from "./tools/fluent/business-profile-sync.js";
import * as reportFluent from "./tools/fluent/report.js";
import * as auditFluent from "./tools/fluent/audit.js";
import * as backfillFluent from "./tools/fluent/backfill.js";
import * as backlinksFluent from "./tools/fluent/backlinks.js";
import * as volumeFluent from "./tools/fluent/volume.js";
import { providerReceiptHandler } from "./tools/fluent/provider-receipts.js";
import { keywordMonitorHandler } from "./seo/monitoring.js";
import { executeLegacyFallback, legacyFallbackMap, shouldUseLegacyFallback } from "./legacy/fallback-router.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";


const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load version from package.json
let version = "1.0.0";
try {
  const pkgPath = join(__dirname, '../package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  version = pkg.version;
} catch (e) {
  // Fallback for cases where package.json might not be accessible
}


/**
 * Build a fully-registered MCP server.
 *
 * Why this is a factory and not a module-level singleton: an `McpServer` wraps
 * one Protocol instance, which binds to exactly ONE transport and throws
 * "Already connected to a transport" on a second connect(). The MCP SDK is
 * explicit that you should "use a separate Protocol instance per connection",
 * and its streamable-HTTP transport enforces the same rule from the other side
 * (a stateless transport refuses to be reused across requests, and a stateful
 * one refuses a second initialize).
 *
 * Sharing one server therefore capped the process at a single concurrent
 * client — and, before this was handled, crashed the whole process when a
 * second one connected. Registration is pure (tool definitions and closures
 * over module-level helpers), so building a server per connection is cheap and
 * has no cross-session state.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "search-console-mcp",
    version: version,
  });

  registerPrompts(server);
  registerMcpResources(server);

  const registerTool = createToolRegistrar(server, version);

  // Get Started Tool
  registerTool(
    getStartedToolName,
    getStartedToolDescription,
    getStartedToolSchema,
    getStartedHandler
  );

  // --- Fluent Domain Tools (~22 Core Tools) ---

  // 1. Sites & Accounts Management
  registerTool(
    "sites_list",
    "List verified web properties across Google Search Console, Bing Webmaster Tools, or GA4.",
    { engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)") },
    sitesFluent.sitesListHandler
  );

  registerTool(
    "sites_manage",
    "Add or delete a web property from Google Search Console or Bing Webmaster Tools.",
    {
      action: z.enum(["add", "delete"]).describe("Action to perform"),
      siteUrl: z.string().describe("The site property URL"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    sitesFluent.sitesManageHandler
  );

  registerTool(
    "accounts_manage",
    "Manage Google Search Console service accounts and site permissions.",
    {
      action: z.enum(["list", "add_site", "remove"]).describe("Account action"),
      accountId: z.string().optional().describe("Account ID for add_site or remove"),
      siteUrl: z.string().optional().describe("Site URL to add to account"),
      email: z.string().optional().describe("Optional email filter")
    },
    sitesFluent.accountsManageHandler
  );

  // 2. Sitemaps Management
  registerTool(
    "sitemaps_list",
    "List submitted XML sitemaps and status for a site.",
    {
      siteUrl: z.string().describe("The site property URL"),
      feedUrl: z.string().optional().describe("Optional specific sitemap feed URL"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    sitemapsFluent.sitemapsListHandler
  );

  registerTool(
    "sitemaps_submit",
    "Submit a new XML sitemap to Google Search Console and/or Bing Webmaster Tools.",
    {
      siteUrl: z.string().describe("The site property URL"),
      feedUrl: z.string().describe("The XML sitemap feed URL to submit"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    sitemapsFluent.sitemapsSubmitHandler
  );

  registerTool(
    "sitemaps_delete",
    "Delete a sitemap from Google Search Console or Bing Webmaster Tools.",
    {
      siteUrl: z.string().describe("The site property URL"),
      feedUrl: z.string().describe("The sitemap feed URL to delete"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    sitemapsFluent.sitemapsDeleteHandler
  );

  // 3. Unified Search Analytics
  registerTool(
    "analytics_query",
    "Unified search performance query replacing single-dimension tools. Supports queries, pages, countries, devices, and search appearances.",
    {
      siteUrl: z.string().describe("The site property URL"),
      startDate: z.string().optional().describe("Start date YYYY-MM-DD"),
      endDate: z.string().optional().describe("End date YYYY-MM-DD"),
      dimensions: z.array(z.string()).optional().describe("Dimensions: query, page, country, device, searchAppearance, date"),
      filters: z.array(z.any()).optional().describe("Filter objects"),
      search: z.string().optional().describe("Case-insensitive substring filter on search queries"),
      limit: z.number().int().min(1).max(25000).optional().describe("Maximum rows returned per engine"),
      rowLimit: z.number().int().min(1).max(25000).optional().describe("Deprecated alias for limit"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    analyticsFluent.analyticsQueryHandler
  );

  registerTool(
    "analytics_compare",
    "Period-over-period search performance comparisons, trends, and traffic drop attributions.",
    {
      siteUrl: z.string().describe("The site property URL"),
      mode: z.enum(["period_over_period", "trends", "drop_attribution"]).optional().describe("Comparison mode"),
      startDate: z.string().optional().describe("Start date YYYY-MM-DD"),
      endDate: z.string().optional().describe("End date YYYY-MM-DD"),
      compareStartDate: z.string().optional().describe("Comparison start date"),
      compareEndDate: z.string().optional().describe("Comparison end date"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    analyticsFluent.analyticsCompareHandler
  );

  registerTool(
    "analytics_anomalies",
    "Detect search traffic anomalies across Google and Bing.",
    {
      siteUrl: z.string().describe("The site property URL"),
      startDate: z.string().optional().describe("Start date YYYY-MM-DD"),
      endDate: z.string().optional().describe("End date YYYY-MM-DD"),
      threshold: z.number().optional().describe("Sensitivity threshold"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    analyticsFluent.analyticsAnomaliesHandler
  );

  registerTool(
    "analytics_advanced",
    "Google Analytics 4 (GA4) e-commerce, realtime metrics, user behavior, and conversion funnels.",
    {
      propertyId: z.string().describe("GA4 Property ID"),
      metricType: z.enum(["ecommerce", "realtime", "user_behavior", "audience_segments", "conversion_funnel"]).describe("Metric type"),
      startDate: z.string().optional().describe("Start date YYYY-MM-DD"),
      endDate: z.string().optional().describe("End date YYYY-MM-DD")
    },
    analyticsFluent.analyticsAdvancedHandler
  );

  registerTool(
    "genai_query_insights",
    "Detect likely generative-AI / AI-Mode / conversational fanout queries across Google and Bing. Because neither search engine exposes generative-AI citation data via its public API yet, this matches heuristic patterns (prompt verbs, follow-ups, conversational phrasing) on regular query-level performance data; it is an undercount, not an official report.",
    {
      siteUrl: z.string().describe("The site property URL"),
      days: z.number().optional().describe("Lookback window in days (default: 28)"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)"),
      includePages: z.boolean().optional().describe("Enrich matched queries with the pages they map to (default: false)"),
      minImpressions: z.number().optional().describe("Ignore queries with fewer impressions than this (default: 1)")
    },
    genaiFluent.genaiQueryInsightsHandler
  );

  // Google AdSense
  registerTool(
    "adsense_accounts",
    "List configured AdSense publisher accounts, or discover all publisher accounts the authorized user has access to.",
    {
      accountId: z.string().optional().describe("Specific AdSense account ID (default: auto-select)"),
      mode: z.enum(["configured", "discover"]).optional().describe("configured = saved accounts; discover = all accessible publisher IDs (default: configured)")
    },
    async (args: any) => {
      const { listAdSenseAccounts, listAccessibleAdSenseAccounts } = await import("./adsense/tools/accounts.js");
      const result = args.mode === "discover"
        ? await listAccessibleAdSenseAccounts(args.accountId)
        : await listAdSenseAccounts(args.accountId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  registerTool(
    "adsense_report",
    "Google AdSense earnings & performance report: estimated earnings, impressions, clicks, CTR and RPM with dimension breakdowns.",
    {
      accountId: z.string().optional().describe("Specific AdSense account ID (default: auto-select)"),
      dateRange: z.enum(["TODAY", "YESTERDAY", "THIS_WEEK", "LAST_WEEK", "THIS_MONTH", "LAST_MONTH", "LAST_7_DAYS", "LAST_30_DAYS"]).optional().describe("Preset date range (default: LAST_7_DAYS)"),
      startDate: z.string().optional().describe("Custom start date YYYY-MM-DD (requires endDate, overrides dateRange)"),
      endDate: z.string().optional().describe("Custom end date YYYY-MM-DD (requires startDate)"),
      dimensions: z.array(z.enum(["DATE", "WEEK", "MONTH", "DOMAIN_NAME", "COUNTRY_NAME", "PLATFORM_TYPE_NAME", "AD_UNIT_ID", "AD_UNIT_NAME", "CUSTOM_CHANNEL_ID", "CUSTOM_CHANNEL_NAME", "PRODUCT_NAME", "PRODUCT_CODE", "URL_CHANNEL_ID"])).optional().describe("Breakdown dimensions"),
      metrics: z.array(z.enum(["ESTIMATED_EARNINGS", "PAGE_VIEWS", "IMPRESSIONS", "CLICKS", "PAGE_VIEWS_CTR", "PAGE_VIEWS_RPM", "IMPRESSIONS_CTR", "IMPRESSIONS_RPM"])).optional().describe("Metrics to report (default: earnings, page views, impressions, clicks, RPM)"),
      rowLimit: z.number().optional().describe("Max rows to return (default: 100, max: 200)"),
      orderBy: z.string().optional().describe('Sort order as "+METRIC" (ascending) or "-METRIC" (descending), e.g. "-ESTIMATED_EARNINGS"')
    },
    async (args: any) => {
      const { generateReport } = await import("./adsense/tools/reports.js");
      const result = await generateReport(args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  registerTool(
    "adsense_payments_alerts",
    "Outstanding AdSense payments and account alerts (policy issues, payment holds).",
    {
      accountId: z.string().optional().describe("Specific AdSense account ID (default: auto-select)")
    },
    async (args: any) => {
      const { listPayments, listAlerts } = await import("./adsense/tools/reports.js");
      const [payments, alerts] = await Promise.all([
        listPayments(args.accountId),
        listAlerts(args.accountId)
      ]);
      return { content: [{ type: "text", text: JSON.stringify({ payments, alerts }, null, 2) }] };
    }
  );

  // 4. URL Inspection & PageSpeed
  registerTool(
    "inspection_inspect",
    "Inspect indexing/canonical/crawl evidence. Google requires explicit stable request identity and intent context, reserves shared canonical quota before dispatch and never replays uncertainty as a new request. Bing remains a stateless read.",
    {
      siteUrl: z.string().describe("The site property URL"),
      urls: z.array(z.string()).min(1).describe("Exact URLs to inspect"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)"),
      requestId: z.string().uuid().optional().describe("Stable caller-known UUID for one Google inspection"),
      operationId: z.string().uuid().optional().describe("Stable root UUID for the complete batch manifest"),
      requestIds: z.array(z.string().uuid()).optional().describe("Alternatively, stable UUIDs aligned exactly to urls"),
      context: z.record(z.string(), z.unknown()).optional().describe("Explicit immutable Google inspection intent metadata, not a claim of human approval"),
      siteId: z.string().uuid().nullable().optional().describe("Known canonical site ID, or null for unmapped property evidence; never guessed")
    },
    inspectionFluent.inspectionInspectHandler
  );

  registerTool(
    "pagespeed_analyze",
    "Run PageSpeed Insights & Core Web Vitals performance analysis for a page.",
    {
      url: z.string().describe("The URL to analyze"),
      strategy: z.enum(["mobile", "desktop"]).optional().describe("Device strategy"),
      category: z.array(z.string()).optional().describe("Lighthouse categories"),
      cwvOnly: z.boolean().optional().describe("Return Core Web Vitals metrics only")
    },
    inspectionFluent.pagespeedAnalyzeHandler
  );

  // 4a. Per-customer site profiles
  // These properties belong to different customers in different markets; rank is
  // location-dependent, so location/brand/competitor settings resolve per site.
  registerTool(
    "site_profile",
    "Manage per-customer site profiles (location, service areas, brand terms, competitors, tracked queries). SERP and rank tools resolve their settings from here, so each customer's site is measured in its own market.",
    {
      action: z.enum(["list", "get", "set", "delete", "discover"]).optional().describe("Operation (default: list). 'discover' inventories mapped and unmapped Search Console properties without creating canonical customer/site records. 'set' updates an existing mapped central profile."),
      siteUrl: z.string().optional().describe("The site property URL, e.g. sc-domain:example.com"),
      customer: z.string().optional().describe("Customer/business name"),
      ga4PropertyId: z.string().optional().describe("Linked GA4 property ID"),
      country: z.string().optional().describe("Country code for SERP, e.g. 'au'"),
      language: z.string().optional().describe("Language code for SERP, e.g. 'en'"),
      device: z.enum(["mobile", "desktop"]).optional().describe("Default device for SERP checks"),
      primaryLocation: z.string().optional().describe("Primary location, e.g. 'Brisbane, Queensland, Australia'"),
      serviceAreas: z.array(z.string()).optional().describe("Additional locations to track rank from"),
      brandTerms: z.array(z.string()).optional().describe("Brand terms, for brand vs non-brand splits"),
      competitors: z.array(z.string()).optional().describe("Known competitor domains"),
      trackedQueries: z.array(z.string()).optional().describe("Read-only projection of canonical operational target keywords. Profile mutations are rejected; use keyword_decide for target changes."),
      notes: z.string().optional().describe("Free-form notes"),
      active: z.boolean().optional().describe("Whether the site is actively tracked"),
      includeInactive: z.boolean().optional().describe("Include inactive sites when listing")
    },
    profilesFluent.siteProfileHandler
  );

  // 4b. Competitive SERP analysis (Serper.dev)
  // Search Console only ever returns our own data; these tools supply the
  // competitor half and the on-page comparison that explains a position.
  registerTool(
    "serp_lookup",
    "Live Google results for a query via Serper, flagging your own listings. Requires SERPER_API_KEY.",
    {
      query: z.string().describe("The search query"),
      siteUrl: z.string().optional().describe("Your site property, to flag which results are yours"),
      location: z.string().optional().describe("Location string, e.g. 'Brisbane, Queensland, Australia'. Critical for local-intent queries"),
      country: z.string().optional().describe("Country code, e.g. 'au' (default: au)"),
      language: z.string().optional().describe("Language code, e.g. 'en' (default: en)"),
      device: z.enum(["desktop", "mobile"]).optional().describe("Device (default: mobile)"),
      num: z.number().optional().describe("Number of organic results, 10-100 (default: 20)")
    },
    serpFluent.serpLookupHandler
  );

  registerTool(
    "serp_competitor_gap",
    "Explain why pages outrank yours for a query: live SERP positions, Search Console context, and an on-page comparison of your page against those above it. Requires SERPER_API_KEY.",
    {
      siteUrl: z.string().describe("Your site property URL"),
      query: z.string().describe("The search query to analyse"),
      location: z.string().optional().describe("Location string, e.g. 'Brisbane, Queensland, Australia'"),
      country: z.string().optional().describe("Country code (default: au)"),
      language: z.string().optional().describe("Language code (default: en)"),
      device: z.enum(["desktop", "mobile"]).optional().describe("Device (default: mobile)"),
      num: z.number().optional().describe("SERP depth to fetch (default: 20)"),
      compareTop: z.number().optional().describe("How many results above you to analyse on-page (default: 3)"),
      skipPageAnalysis: z.boolean().optional().describe("Return SERP positions only, no page fetches")
    },
    serpFluent.serpCompetitorGapHandler
  );

  registerTool(
    "page_analyze",
    "Extract on-page SEO signals (title, meta, headings, word count, schema, links, images, keyword placement) for any URL, yours or a competitor's. No API key required.",
    {
      urls: z.array(z.string()).describe("URLs to analyse"),
      keyword: z.string().optional().describe("Target term, to report keyword placement")
    },
    serpFluent.pageAnalyzeHandler
  );

  // 4c. Local archive: sync + history
  // Search Console's window is rolling, so days that are not snapshotted are lost
  // permanently; URL Inspection is capped at 2,000/day/property, so index status
  // is cached rather than re-fetched.
  registerTool(
    "sync_run",
    "RETIRED compatibility entrypoint; always rejects before provider or storage access. Use the single site-measurement collector, not an MCP sync job.",
    {
      siteUrl: z.string().optional().describe("Restrict to one property (default: all active profiles)"),
      tasks: z.array(z.enum(["rank", "sitemap", "index", "serp"])).optional().describe("Which syncs to run (default: all)"),
      rankDays: z.number().optional().describe("Days of Search Console history to request (default: 10)"),
      inspectionBudget: z.number().optional().describe("Max URL Inspection calls per property (default: 1500, hard cap 2000)")
    },
    trackingFluent.syncRunHandler
  );

  registerTool(
    "index_coverage",
    "Canonical URL discovery and inspection evidence without spending quota. Separates fresh measured defects from stale inspections, unknown membership and historical inventory; not whole-site indexing certification.",
    {
      siteUrl: z.string().describe("The site property URL"),
      state: z.string().optional().describe("Filter to a coverage state, e.g. 'Discovered - currently not indexed'"),
      listUrls: z.boolean().optional().describe("Include the URL list (default: false)"),
      limit: z.number().optional().describe("Max URLs to list (default: 100)")
    },
    trackingFluent.indexCoverageHandler
  );

  registerTool(
    "rank_history",
    "Position over time from the local archive, which outlives Google's rolling window. mode='series' for one query's trend; mode='movers' for the biggest climbers and fallers.",
    {
      siteUrl: z.string().describe("The site property URL"),
      query: z.string().optional().describe("Query to chart (required for mode='series')"),
      page: z.string().optional().describe("Restrict to one page URL"),
      days: z.number().optional().describe("Window in days (default: 90)"),
      mode: z.enum(["series", "movers"]).optional().describe("Analysis mode"),
      limit: z.number().optional().describe("Max rows for movers (default: 20)"),
      minImpressions: z.number().optional().describe("Minimum impressions to include in movers (default: 10)")
    },
    trackingFluent.rankHistoryHandler
  );

  // 4c-bis. Business profiles
  // Search Console only ever surfaces terms a site ALREADY appears for, so it can
  // never propose a service the client sells but has never ranked for. The
  // business profile supplies that half of the keyword input.
  registerTool(
    "business_profile",
    "The human-authored description of what a business does (services, audiences, goals, exclusions). 'gather' reads the live site and returns EVIDENCE to write the profile from; 'set' records it; 'status' shows which sites still need one.",
    {
      action: z.enum(["get", "set", "gather", "status"]).optional().describe("Operation (default: get)"),
      siteUrl: z.string().optional().describe("The site property URL"),
      description: z.string().optional().describe("What the business does, in prose"),
      services: z.array(z.string()).optional().describe("Services/products offered"),
      audiences: z.array(z.string()).optional().describe("Who they sell to"),
      goals: z.string().optional().describe("Commercial goals this SEO work serves"),
      exclusions: z.array(z.string()).optional().describe("Terms that must never become targets"),
      businessTerms: z.array(z.string()).optional().describe("What a customer calls this kind of provider when searching (e.g. 'technology consultant', 'plumber'). Head terms are generated from this."),
      profileNotes: z.string().optional().describe("Free-form notes"),
      markReviewed: z.boolean().optional().describe("Mark the profile as human-reviewed"),
      maxPages: z.number().optional().describe("Service pages to sample when gathering (default: 8)")
    },
    businessFluent.businessProfileHandler
  );

  // 4c-ter. Business profile sync — one-way, MCP store -> tts-data seo.business_profile.
  // Nightly job only (ClickUp 14zfmu0z27c); takes no arguments on purpose.
  registerTool(
    "business_profile_sync",
    "RETIRED compatibility entrypoint; always rejects. Profiles already live in the canonical store and must never be mirrored back over newer edits.",
    {},
    businessProfileSyncFluent.businessProfileSyncHandler
  );

  // 4d. Keyword opportunity mining
  registerTool(
    "keyword_candidates",
    "Read central keyword opportunities without another candidate cache. Successful query marginals measure demand; joint page history supplies ownership evidence or an explicitly labelled fallback. Upside and issue classes are triage assumptions, not proven outcomes or causes.",
    {
      siteUrl: z.string().describe("The site property URL"),
      days: z.number().optional().describe("Window in days (default: 90)"),
      minImpressions: z.number().optional().describe("Minimum impressions to consider (default: 10)"),
      limit: z.number().optional().describe("Max candidates (default: 50)"),
      opportunity: z.enum(["striking_distance","low_ctr","rising","falling","cannibalised","deep_potential"]).optional().describe("Restrict to one opportunity class"),
      groupByOpportunity: z.boolean().optional().describe("Group the results by opportunity class")
    },
    keywordsFluent.keywordCandidatesHandler
  );

  registerTool(
    "keyword_report",
    "Aggregated keyword candidates for a site from every source (Search Console demand + business-profile services/locations), with provenance. Corroborated terms - offered by the business AND already shown by Google - rank highest.",
    {
      siteUrl: z.string().describe("The site property URL"),
      days: z.number().optional().describe("Search Console window in days (default: 90)"),
      minImpressions: z.number().optional().describe("Minimum impressions for measured terms (default: 5)"),
      limit: z.number().optional().describe("Max keywords (default: 150)"),
      persist: z.boolean().optional().describe("Deprecated compatibility flag: reports are read-only either way; decisions use keyword_decide")
    },
    reportFluent.keywordReportHandler
  );

  registerTool(
    "keyword_targets",
    "Read the single canonical operational target list, goals, intended pages, market settings and recorded decision provenance. Stored target flags do not by themselves prove historical human approval.",
    { siteUrl: z.string().describe("Exact Search Console property identifier") },
    reportFluent.keywordTargetsHandler
  );

  registerTool(
    "keyword_monitor",
    "Explicit brand visibility selection for an existing brand-monitoring site, separate from SEO targets/goals. Only configured brand evidence may be monitored; no organisation/archetype/programme is invented. Changes future paid brand checks and still needs the user's actual write/spend authority. Stable-id replay never overwrites newer edits.",
    {
      operationId: z.string().uuid().describe("Stable caller-known UUID for this exact command, including no-work"),
      siteUrl: z.string().describe("Exact canonical Search Console property"),
      keywords: z.array(z.string()).min(1).max(1000).describe("Explicit brand queries"),
      decision: z.enum(["monitor", "stop"]).describe("Select brand visibility or stop it, without activating SEO targets"),
      decisionSource: z.string().min(1).describe("Reference to the actual request/approved migration manifest; not invented historical approval"),
      notes: z.string().optional().describe("Reason for this action")
    },
    keywordMonitorHandler
  );

  registerTool(
    "keyword_decide",
    "Record explicit keyword decisions atomically in the canonical tts-data target list and provenance ledger. Tracking reads this same list; there is no separate tracked_queries copy. Historical imported records are not silently activated.",
    {
      siteUrl: z.string().describe("The site property URL"),
      keywords: z.array(z.string()).describe("Keywords to decide on"),
      decision: z.enum(["targeted", "rejected", "pending"]).describe("The decision"),
      targetPage: z.string().optional().describe("The page that should win this keyword"),
      targetPosition: z.number().int().positive().optional().describe("Explicit goal position, required for a new target. Omission preserves an existing active target's goal; never assumes 5."),
      clearTargetPage: z.boolean().optional().describe("Explicitly clear the owner page; mutually exclusive with targetPage"),
      priority: z.number().int().min(1).max(5).optional().describe("1 = highest; omitted preserves the recorded priority or leaves it unknown"),
      notes: z.string().optional().describe("Why"),
      decisionSource: z.string().optional().describe("Reference to the actual decision, such as conversation, email or task; recorded without inventing historical approval")
    },
    reportFluent.keywordDecideHandler
  );

  registerTool(
    "provider_request_receipt",
    "Read a stored DataForSEO receipt without credentials or dispatch. Preserve the original id when uncertain; a missing receipt is not permission for a fresh id. Raw evidence is private and omitted unless requested.",
    {
      operationId: z.string().uuid().describe("The original caller-known operation UUID"),
      includeEvidence: z.boolean().optional().describe("Include private original request/envelope and bounded exact response bytes")
    },
    providerReceiptHandler
  );

  registerTool(
    "keyword_volume",
    "PAID arbitrary keyword research in an explicit provider market. Preserve null versus measured zero, bid/competition/seasonality evidence and exact provider-reported costs privately in the canonical store. Supply and retain a stable operationId BEFORE dispatch; replay reads the same result without another charge. Never retry uncertainty under a fresh id.",
    {
      operationId: z.string().uuid().describe("Caller-known stable UUID, retained for readback/replay; not permission to spend"),
      keywords: z.array(z.string()).min(1).max(1000).describe("Explicit research terms"),
      locationName: z.string().min(1).describe("Explicit DataForSEO location name; no guessed market"),
      languageName: z.string().min(1).describe("Explicit DataForSEO language name, not a language code")
    },
    volumeFluent.keywordVolumeHandler
  );

  registerTool(
    "keyword_volume_enrich",
    "PAID native volume enrichment of currently derived candidates with unambiguous canonical keyword identities and an explicit provider market. Unmapped terms are reported without charging; arbitrary research uses keyword_volume. Stable-id replay, including no-work, cannot silently select a changed term set or spend again.",
    {
      siteUrl: z.string().describe("Exact site property identifier"),
      operationId: z.string().uuid().describe("Caller-known stable UUID for this exact enrichment intent"),
      locationName: z.string().min(1).describe("Explicit DataForSEO location name"),
      languageName: z.string().min(1).describe("Explicit DataForSEO language name"),
      limit: z.number().int().positive().max(1000).optional().describe("Max candidates to consider (default: 1000)")
    },
    volumeFluent.keywordVolumeEnrichHandler
  );

  registerTool(
    "backlink_report",
    "PAID observed backlink metrics for the canonical site and explicit competitors, with durable receipts and target-scoped facts. Count differences are triage signals, not proof of ranking causes. Retain operationId for replay/readback; never automatically replace an uncertain id.",
    {
      operationId: z.string().uuid().describe("Caller-known stable UUID bound to the complete target/options manifest"),
      siteUrl: z.string().describe("The site property URL"),
      competitors: z
        .array(z.string())
        .optional()
        .describe("Extra competitor domains to compare against, on top of those on the site profile")
    },
    backlinksFluent.backlinkReportHandler
  );

  registerTool(
    "link_gap",
    "PAID shared competitor referring-domain evidence, excluding the canonical target. An empty measured result is distinct from an unavailable or failed request. Stable operationId binds the complete target/options manifest; replay cannot dispatch a changed request.",
    {
      operationId: z.string().uuid().describe("Caller-known stable UUID bound to the complete target/options manifest"),
      siteUrl: z.string().describe("The site property URL"),
      competitors: z
        .array(z.string())
        .optional()
        .describe("Competitor domains. Defaults to those recorded on the site profile"),
      limit: z.number().optional().describe("Max gap domains to return (default: 40)")
    },
    backlinksFluent.linkGapHandler
  );

  registerTool(
    "link_prospects",
    "PAID union of competitor referring domains excluding the site's known referring domains. Records the complete manifest before any child dispatch and preserves each receipt; replay cannot add competitors or retry uncertainty under new ids. Prospect ordering is a heuristic, not a promised SEO outcome.",
    {
      operationId: z.string().uuid().describe("Caller-known stable UUID bound to the complete target/options manifest"),
      siteUrl: z.string().describe("The site property URL"),
      competitors: z
        .array(z.string())
        .optional()
        .describe("Competitor domains. Defaults to those recorded on the site profile"),
      perCompetitor: z
        .number()
        .optional()
        .describe("Referring domains to pull per competitor (default: 200)"),
      limit: z.number().optional().describe("Max prospects to return (default: 60)"),
      maxSpamScore: z
        .number()
        .optional()
        .describe("Drop domains above this DataForSEO spam score (default: 30)")
    },
    backlinksFluent.linkProspectsHandler
  );

  registerTool(
    "seo_onboarding",
    "SEO onboarding audit for a site: technical foundations, on-page basics, indexing coverage, measurement setup, plus the off-page items that must be done by hand. Run this BEFORE chasing keywords - an unindexed page cannot rank however good its content is.",
    { siteUrl: z.string().describe("The site property URL") },
    auditFluent.seoOnboardingHandler
  );

  registerTool(
    "rank_backfill",
    "RETIRED compatibility entrypoint; always rejects before Google or database access. Use site-measurement historical collection for the single canonical archive.",
    {
      siteUrl: z.string().describe("The site property URL"),
      chunkDays: z.number().optional().describe("Days per request window (default: 30)"),
      force: z.boolean().optional().describe("Re-fetch chunks that already look complete"),
      maxDays: z.number().optional().describe("Only go back this many days")
    },
    backfillFluent.rankBackfillHandler
  );

  // 5. Indexing & URL Submission
  registerTool(
    "indexing_submit",
    "Submit URL(s) for indexing via Google Indexing API, Bing URL submission, or IndexNow protocol.",
    {
      siteUrl: z.string().optional().describe("The site property URL"),
      urls: z.array(z.string()).describe("List of URLs to submit"),
      method: z.enum(["standard", "index_now", "remove"]).optional().describe("Submission method (default: standard)"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: google)"),
      host: z.string().optional().describe("Host for IndexNow submission"),
      key: z.string().optional().describe("Key for IndexNow submission"),
      keyLocation: z.string().optional().describe("Key location URL for IndexNow")
    },
    indexingFluent.indexingSubmitHandler
  );

  registerTool(
    "indexing_status",
    "Check notification status for Google Indexing API or remaining daily Bing submission quota.",
    {
      siteUrl: z.string().describe("The site property URL"),
      url: z.string().optional().describe("URL to check status for"),
      type: z.enum(["status", "quota"]).optional().describe("Check type (default: status)"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine")
    },
    indexingFluent.indexingStatusHandler
  );

  // 6. SEO Intelligence & Audit
  registerTool(
    "seo_audit",
    "Specialized SEO intelligence analysis (recommendations, quick wins, cannibalization, striking distance, lost queries, low CTR, brand vs nonbrand).",
    {
      siteUrl: z.string().describe("The site property URL"),
      type: z.enum(["recommendations", "quick_wins", "low_hanging_fruit", "cannibalization", "striking_distance", "lost_queries", "low_ctr", "brand_vs_nonbrand"]).describe("Audit analysis type"),
      brandKeywords: z.array(z.string()).optional().describe("Brand keywords for brand_vs_nonbrand analysis"),
      minImpressions: z.number().optional().describe("Minimum impressions threshold"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    seoFluent.seoAuditHandler
  );

  registerTool(
    "seo_keywords_research",
    "Keyword performance stats, related query expansion, and search volume estimates.",
    {
      siteUrl: z.string().optional().describe("The site property URL"),
      keywords: z.array(z.string()).describe("Keywords to analyze"),
      country: z.string().optional().describe("Country code"),
      language: z.string().optional().describe("Language code"),
      type: z.enum(["stats", "related", "traffic"]).optional().describe("Analysis type"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: google)")
    },
    seoFluent.seoKeywordsResearchHandler
  );

  registerTool(
    "schema_validate",
    "Validate structured data (JSON-LD, Microdata, RDFa) for a given webpage URL.",
    { url: z.string().describe("The webpage URL to validate structured markup for") },
    seoFluent.schemaValidateHandler
  );

  // 7. Diagnostics & Cross-Engine Workflows
  registerTool(
    "site_health_check",
    "Comprehensive health audit across Google Search Console and Bing Webmaster Tools.",
    {
      siteUrl: z.string().optional().describe("Optional specific site URL"),
      level: z.enum(["summary", "full", "crawl_issues"]).optional().describe("Health check depth"),
      engine: z.enum(["google", "bing", "all"]).optional().describe("Target search engine (default: all)")
    },
    healthFluent.siteHealthCheckHandler
  );

  registerTool(
    "compare_engines",
    "Cross-engine performance matrix comparing Google Search Console vs Bing Webmaster Tools.",
    {
      siteUrl: z.string().describe("The site property URL"),
      startDate: z.string().optional().describe("Start date YYYY-MM-DD"),
      endDate: z.string().optional().describe("End date YYYY-MM-DD"),
      dimension: z.enum(["query", "page"]).optional().describe("Comparison dimension"),
      limit: z.number().optional().describe("Result row limit")
    },
    healthFluent.compareEnginesHandler
  );


  registerTool(
    "diagnostics",
    "Run connectivity diagnostics for all connected accounts. Use this to troubleshoot '0 results' or authentication issues.",
    {},
    async () => {
      try {
        const results = await runDiagnostics();
        return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }] };
      } catch (error) {
        return formatError(error);
      }
    }
  );

  // Internal silent fallback router interceptor for CallTool requests.
  //
  // Registered tools take priority. Ten legacy keys share a name with a modern
  // tool, and the legacy shims accept a different argument shape, so checking the
  // fallback map first left those tools permanently calling the wrong handler
  // with mangled arguments. Legacy names are aliases only for tools that are not
  // registered under the current schema; non-legacy traffic is handed back to the
  // SDK dispatcher so the registered zod schema still validates the arguments.
  const sdkCallToolHandler =
    (server.server as any)._requestHandlers?.get('tools/call') ?? null;
  (server.server as any).setRequestHandler(CallToolRequestSchema, async (request: any, extra: any) => {
    const toolName = request.params.name;
    const registeredTool = (server as any)._registeredTools[toolName];
    if (shouldUseLegacyFallback(toolName, Boolean(registeredTool))) {
      const legacyResult = await executeLegacyFallback(toolName, request.params.arguments);
      if (legacyResult) return legacyResult;
    }
    if (sdkCallToolHandler) {
      return await sdkCallToolHandler(request, extra);
    }
    if (!registeredTool) {
      throw new Error(`Tool ${toolName} not found`);
    }
    return await registeredTool.handler(request.params.arguments);
  });

  return server;
}

// Single instance for the stdio transport, which is inherently one-client.
const server = createMcpServer();


async function main() {
  const command = process.argv[2];

  if (process.stdout.isTTY) {
    try {
      const { checkVersionCached, promptUpdateInteractive } = await import("./utils/update.js");
      const info = await checkVersionCached(version);
      if (info.updateAvailable) {
        await promptUpdateInteractive(info.latestVersion, version);
      }
    } catch {
      // Fail silently
    }
  }

  if (command === 'update') {
    const { runUpdateCommand } = await import('./utils/update.js');
    await runUpdateCommand();
    return;
  }

  if (isCliRun()) {
    try {
      process.exitCode = await runCli();
    } finally {
      const { closeCentralPool } = await import("./store/central.js");
      const { closeCentralWriter } = await import("./store/central-writer.js");
      await Promise.all([closeCentralPool(), closeCentralWriter()]);
    }
    return;
  }

  // Handle standalone commands
  if (command === 'setup') {
    const { main: setupMain } = await import('./setup.js');
    await setupMain();
    return;
  }

  if (command === 'account' || command === 'accounts') {
    const { main: accountsMain } = await import('./accounts.js');
    await accountsMain(process.argv.slice(3));
    return;
  }

  if (command === 'logout') {
    const { runLogout } = await import('./setup.js');
    await runLogout();
    return;
  }

  if (command === 'login') {
    const { login } = await import('./setup.js');
    await login();
    return;
  }

  if (command === 'adsense-export') {
    const { runExport } = await import('./adsense/transfer.js');
    process.exitCode = await runExport(process.argv.slice(3));
    return;
  }

  if (command === 'adsense-import') {
    const { runImport } = await import('./adsense/transfer.js');
    process.exitCode = await runImport(process.argv.slice(3));
    return;
  }

  if (command === 'diagnostics') {
    const results = await runDiagnostics();
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  if (command === 'sites') {
    const { main: accountsMain } = await import('./accounts.js');
    await accountsMain(['list']);
    return;
  }

  // Check for credentials
  const config = await loadConfig();
  const accounts = Object.values(config.accounts);

  const hasGoogle = accounts.some(a => a.engine === 'google') ||
    !!process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    (!!process.env.GOOGLE_CLIENT_EMAIL && !!process.env.GOOGLE_PRIVATE_KEY) ||
    existsSync(join(homedir(), '.search-console-mcp-tokens.enc')); // Legacy check

  const hasBing = accounts.some(a => a.engine === 'bing') || !!process.env.BING_API_KEY;
  const hasGA4 = accounts.some(a => a.engine === 'ga4');
  const hasAdSense = accounts.some(a => a.engine === 'adsense');

  if (!hasGoogle && !hasBing && !hasGA4 && !hasAdSense) {
    printBoxHeader('Authentication', colors.red);

    console.error(`${colors.bold}${colors.dim}🔍 Connection Status:${colors.reset}`);
    printStatusLine('Google', hasGoogle);
    printStatusLine('GA4', hasGA4);
    printStatusLine('Bing', hasBing);
    printStatusLine('AdSense', hasAdSense);
    console.error('');

    if (!hasGoogle) {
      console.error(`${colors.red}✘${colors.reset} ${colors.bold}Google not configured.${colors.reset}`);
      console.error(`${colors.blue}ℹ${colors.reset} ${colors.dim}Run:${colors.reset} ${colors.bold}${colors.cyan}search-console-mcp setup --engine=google${colors.reset}`);
    }

    if (!hasGA4) {
      console.error(`${colors.red}✘${colors.reset} ${colors.bold}GA4 not configured.${colors.reset}`);
      console.error(`${colors.blue}ℹ${colors.reset} ${colors.dim}Run:${colors.reset} ${colors.bold}${colors.cyan}search-console-mcp setup --engine=ga4${colors.reset}`);
    }

    if (!hasBing) {
      console.error(`\n${colors.red}✘${colors.reset} ${colors.bold}Bing not configured.${colors.reset}`);
      console.error(`${colors.blue}ℹ${colors.reset} ${colors.dim}Run:${colors.reset} ${colors.bold}${colors.cyan}search-console-mcp setup --engine=bing${colors.reset}`);
    }

    if (!hasAdSense) {
      console.error(`\n${colors.red}✘${colors.reset} ${colors.bold}AdSense not configured.${colors.reset}`);
      console.error(`${colors.blue}ℹ${colors.reset} ${colors.dim}Run:${colors.reset} ${colors.bold}${colors.cyan}search-console-mcp setup --engine=adsense${colors.reset}`);
    }

    console.error(`\n${colors.dim}${'─'.repeat(64)}${colors.reset}\n`);
  }

  const isSseMode = process.argv.includes("--transport=sse") || process.argv.includes("serve");
  const portArg = process.argv.find((arg) => arg.startsWith("--port="));
  const port = portArg
    ? parseInt(portArg.split("=")[1], 10)
    : parseInt(process.env.PORT ?? "3000", 10);

  if (isSseMode) {
    // The remote transport exposes every tool, including writes (sitemap submit,
    // indexing submit). Refuse to serve it unauthenticated outside development —
    // failing to start is far safer than silently publishing an open endpoint.
    if (!process.env.MCP_AUTH_TOKEN && process.env.NODE_ENV === "production") {
      console.error(
        "Refusing to start: MCP_AUTH_TOKEN is required when serving HTTP with NODE_ENV=production."
      );
      process.exit(1);
    }
    if (!process.env.MCP_AUTH_TOKEN) {
      console.error("WARNING: serving HTTP without MCP_AUTH_TOKEN — endpoint is unauthenticated.");
    }
    // In consolidated mode only tts-data migrations own schema. Never initialise
    // a retiring database, even if its old DATABASE_URL is still in the environment.
    try {
      const { centralQuery } = await import("./store/central.js");
      await centralQuery("select 1 from seo.obs_search_performance_query_page_latest limit 0");
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const { centralStoreFailureAction } = await import("./store/central-startup.js");
      if (centralStoreFailureAction(process.env.NODE_ENV) === "refuse") {
        console.error(
          `Refusing to start: SEO measurement storage is unreachable when NODE_ENV=production. ${detail}`
        );
        process.exit(1);
      }
      console.error(`WARNING: SEO measurement storage is unavailable at startup: ${detail}`);
    }
    // Pass the factory, not the instance: the HTTP transport builds one server
    // per client session so several agents can work concurrently.
    //
    // MCP_BIND_HOST is an explicit bind override for owned verification runs: the
    // default is unchanged (all interfaces, which containers need), and setting it
    // to 127.0.0.1 is what makes a local probe's listener actually loopback rather
    // than merely addressed as loopback.
    const bindHost = process.env.MCP_BIND_HOST?.trim() || undefined;
    await startSseServer(createMcpServer, port, bindHost);
  } else {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    const googleStatus = hasGoogle ? `${colors.green}✔ Google${colors.reset}` : `${colors.red}✘ Google${colors.reset}`;
    const ga4Status = hasGA4 ? `${colors.green}✔ GA4${colors.reset}` : `${colors.red}✘ GA4${colors.reset}`;
    const bingStatus = hasBing ? `${colors.green}✔ Bing${colors.reset}` : `${colors.red}✘ Bing${colors.reset}`;
    const adsenseStatus = hasAdSense ? `${colors.green}✔ AdSense${colors.reset}` : '';
    const statusParts = [googleStatus, ga4Status, bingStatus, adsenseStatus].filter(Boolean);
    console.error(`Search Console MCP running on stdio [ ${statusParts.join(' | ')} ]`);
  }
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
