# 🔄 Backward Compatibility & Migration Guide

Search Console MCP has over 1,000 weekly active installs. v2.0 promised that existing scripts, AI agent workflows and automation pipelines would keep working. This page is the contract for that promise, and it is now accurate about its own size.

## What is actually supported

The fallback router (`src/legacy/fallback-router.ts`) historically held **75** legacy aliases — not the "~96" this page used to claim. The current state:

- **64 legacy aliases remain**, each deprecated (see [Deprecation](#deprecation) below).
- **10 names are now served by registered tools** of the same name, not by aliases. The alias entries were removed because a registered tool always wins the dispatch, so those shims could never run.
- **`sites_get` was removed** outright, because it never returned single-site data (see [Removed names](#removed-names)).

## How dispatch works

When an MCP client calls a tool name:

1. If a **registered (fluent) tool** has that name, it runs. A legacy alias can never shadow it.
2. Otherwise the **Fallback Router** maps the legacy name and arguments onto its modern fluent handler.
3. Results are returned in the same structure the alias always produced.

```
                  ┌──────────────────────────────┐
                  │   Incoming MCP Tool Request  │
                  └──────────────┬───────────────┘
                                 │
                 Is it a registered tool? (e.g. sites_list)
                                / \
                              /     \
                            YES      NO (legacy alias)
                            /         \
   ┌───────────────────────┐           ┌─────────────────────────────┐
   │ Registered tool runs  │           │ Fallback Router             │
   └───────────────────────┘           │ (legacy/fallback-router.ts) │
                                       └──────────────┬──────────────┘
                                                      │ map + delegate
                                                      ▼
                                       ┌─────────────────────────────┐
                                       │ Target fluent handler       │
                                       └─────────────────────────────┘
```

## Deprecation

Every alias below is deprecated. On dispatch the router writes **one line to stderr**, naming the replacement:

```
DEPRECATED legacy tool "bing_sites_list": use "sites_list" instead. "bing_sites_list" will be removed in a future release.
```

Response payloads are **byte-identical** to what the alias returned before: the notice never touches `content[0].text`, because a suffix there would break a consumer's `JSON.parse`. The dispatch test asserts this by comparing the serialised result with the handler's own output.

Eight aliases had no reference in any repository, test or doc. One of them (`sites_get`) was removed immediately as a correctness defect; the other **7 will be retired first, after one deprecation cycle**:

`analytics_top_pages`, `analytics_by_country`, `analytics_search_appearance`, `bing_analytics_trends`, `bing_seo_cannibalization`, `bing_seo_lost_queries`, `bing_brand_analysis`.

## Full legacy alias table (64, all deprecated)

| Legacy Tool Name | Modern Fluent Tool Call | Notes |
| :--- | :--- | :--- |
| **`sites_add`** | `sites_manage({ siteUrl, action: "add", engine: "google" })` | — |
| **`sites_delete`** | `sites_manage({ siteUrl, action: "delete", engine: "google" })` | — |
| **`bing_sites_list`** | `sites_list({ engine: "bing" })` | — |
| **`bing_sites_add`** | `sites_manage({ siteUrl, action: "add", engine: "bing" })` | — |
| **`bing_sites_delete`** | `sites_manage({ siteUrl, action: "delete", engine: "bing" })` | — |
| **`accounts_list`** | `accounts_manage({ action: "list" })` | — |
| **`accounts_add_site`** | `accounts_manage({ accountId, siteUrl, action: "add_site" })` | — |
| **`accounts_remove`** | `accounts_manage({ accountId, action: "remove" })` | — |
| **`sitemaps_get`** | `sitemaps_list({ siteUrl, feedUrl, engine: "google" })` | — |
| **`bing_sitemaps_list`** | `sitemaps_list({ siteUrl, engine: "bing" })` | — |
| **`bing_sitemaps_submit`** | `sitemaps_submit({ siteUrl, feedUrl, engine: "bing" })` | — |
| **`bing_sitemaps_delete`** | `sitemaps_delete({ siteUrl, feedUrl, engine: "bing" })` | — |
| **`indexing_submit_url`** | `indexing_submit({ siteUrl, url, engine, method: "standard" })` | — |
| **`indexing_batch_submit`** | `indexing_submit({ siteUrl, urls, engine, method: "standard" })` | — |
| **`indexing_remove_url`** | `indexing_submit({ siteUrl, url, method: "remove" })` | — |
| **`bing_url_submit`** | `indexing_submit({ siteUrl, url, method: "standard", engine: "bing" })` | — |
| **`bing_url_submit_batch`** | `indexing_submit({ siteUrl, urlList, method: "standard", engine: "bing" })` | — |
| **`bing_index_now`** | `indexing_submit({ urlList, host, key, keyLocation, method: "index_now" })` | — |
| **`bing_url_submission_quota`** | `indexing_status({ siteUrl, type: "quota", engine: "bing" })` | — |
| **`inspection_batch`** | `inspection_inspect({ siteUrl, urls, requestId, operationId, requestIds, context, siteId, engine: "google" })` | — |
| **`bing_url_info`** | `inspection_inspect({ siteUrl, url, engine: "bing" })` | — |
| **`pagespeed_core_web_vitals`** | `pagespeed_analyze({ url, strategy, cwvOnly: true })` | — |
| **`bing_analytics_query`** | `analytics_query({ siteUrl, startDate, endDate, dimensions, filters, rowLimit, engine: "bing" })` | — |
| **`analytics_performance_summary`** | `analytics_query({ siteUrl, startDate, endDate, engine: "google" })` | — |
| **`analytics_top_queries`** | `analytics_query({ siteUrl, limit, engine: "google", dimensions: ["query"] })` | — |
| **`analytics_top_pages`** | `analytics_query({ siteUrl, limit, engine: "google", dimensions: ["page"] })` | — |
| **`analytics_by_country`** | `analytics_query({ siteUrl, engine: "google", dimensions: ["country"] })` | — |
| **`analytics_search_appearance`** | `analytics_query({ siteUrl, engine: "google", dimensions: ["searchAppearance"] })` | — |
| **`analytics_time_series`** | `analytics_query({ siteUrl, startDate, endDate, engine: "google", dimensions: ["date"] })` | — |
| **`bing_analytics_time_series`** | `analytics_query({ siteUrl, startDate, endDate, engine: "bing", dimensions: ["date"] })` | — |
| **`bing_get_top_queries`** | `analytics_query({ siteUrl, limit, engine: "bing", dimensions: ["query"] })` | — |
| **`bing_get_top_pages`** | `analytics_query({ siteUrl, limit, engine: "bing", dimensions: ["page"] })` | — |
| **`bing_analytics_page`** | `analytics_query({ siteUrl, engine: "bing", dimensions: ["page"] })` | — |
| **`bing_analytics_page_query`** | `analytics_query({ siteUrl, engine: "bing", dimensions: ["page", "query"] })` | — |
| **`bing_analytics_query_page`** | `analytics_query({ siteUrl, engine: "bing", dimensions: ["query", "page"] })` | — |
| **`analytics_compare_periods`** | `analytics_compare({ siteUrl, startDate, endDate, compareStartDate, compareEndDate, mode: "period_over_period", engine: "google" })` | — |
| **`bing_analytics_compare_periods`** | `analytics_compare({ siteUrl, startDate, endDate, compareStartDate, compareEndDate, mode: "period_over_period", engine: "bing" })` | — |
| **`analytics_trends`** | `analytics_compare({ siteUrl, startDate, endDate, mode: "trends", engine: "google" })` | — |
| **`bing_analytics_trends`** | `analytics_compare({ siteUrl, startDate, endDate, mode: "trends", engine: "bing" })` | — |
| **`analytics_drop_attribution`** | `analytics_compare({ siteUrl, startDate, endDate, mode: "drop_attribution", engine: "google" })` | — |
| **`bing_analytics_drop_attribution`** | `analytics_compare({ siteUrl, startDate, endDate, mode: "drop_attribution", engine: "bing" })` | — |
| **`bing_analytics_detect_anomalies`** | `analytics_anomalies({ siteUrl, startDate, endDate, threshold, engine: "bing" })` | — |
| **`seo_recommendations`** | `seo_audit({ siteUrl, type: "recommendations", engine: "google" })` | — |
| **`bing_seo_recommendations`** | `seo_audit({ siteUrl, type: "recommendations", engine: "bing" })` | — |
| **`seo_quick_wins`** | `seo_audit({ siteUrl, type: "quick_wins", engine: "google" })` | — |
| **`seo_low_hanging_fruit`** | `seo_audit({ siteUrl, minImpressions, type: "low_hanging_fruit", engine: "google" })` | — |
| **`bing_opportunity_finder`** | `seo_audit({ siteUrl, minImpressions, type: "low_hanging_fruit", engine: "bing" })` | — |
| **`seo_cannibalization`** | `seo_audit({ siteUrl, type: "cannibalization", engine: "google" })` | — |
| **`bing_seo_cannibalization`** | `seo_audit({ siteUrl, type: "cannibalization", engine: "bing" })` | — |
| **`seo_striking_distance`** | `seo_audit({ siteUrl, type: "striking_distance", engine: "google" })` | — |
| **`bing_striking_distance`** | `seo_audit({ siteUrl, type: "striking_distance", engine: "bing" })` | — |
| **`seo_lost_queries`** | `seo_audit({ siteUrl, type: "lost_queries", engine: "google" })` | — |
| **`bing_seo_lost_queries`** | `seo_audit({ siteUrl, type: "lost_queries", engine: "bing" })` | — |
| **`seo_low_ctr_opportunities`** | `seo_audit({ siteUrl, minImpressions, type: "low_ctr", engine: "google" })` | — |
| **`bing_low_ctr_opportunities`** | `seo_audit({ siteUrl, minImpressions, type: "low_ctr", engine: "bing" })` | — |
| **`seo_brand_vs_nonbrand`** | `seo_audit({ siteUrl, brandKeywords, type: "brand_vs_nonbrand", engine: "google" })` | — |
| **`bing_brand_analysis`** | `seo_audit({ siteUrl, brandKeywords, type: "brand_vs_nonbrand", engine: "bing" })` | — |
| **`bing_keywords_stats`** | `seo_keywords_research({ keywords, country, language, type: "stats" })` | — |
| **`bing_related_keywords`** | `seo_keywords_research({ keyword, country, language, type: "related" })` | — |
| **`bing_rank_traffic_stats`** | `seo_keywords_research({ siteUrl, type: "traffic" })` | — |
| **`sites_health_check`** | `site_health_check({ siteUrl, engine: "google" })` | — |
| **`bing_sites_health`** | `site_health_check({ siteUrl, engine: "bing" })` | — |
| **`bing_crawl_issues`** | `site_health_check({ siteUrl, level: "crawl_issues", engine: "bing" })` | — |
| **`bing_crawl_stats`** | `site_health_check({ siteUrl, level: "crawl_issues", engine: "bing" })` | — |

## Names that are now registered tools (not aliases)

These ten were legacy aliases **and** registered tools. Because a registered tool always wins, the alias could never run, so the alias entry was removed. Call them as tools exactly as before:

| Name | Served by |
| :--- | :--- |
| `sites_list` | registered tool (supports `engine: "google" \| "bing" \| "all"`) |
| `sitemaps_list` | registered tool |
| `sitemaps_submit` | registered tool |
| `sitemaps_delete` | registered tool |
| `indexing_status` | registered tool |
| `inspection_inspect` | registered tool (takes `urls: string[]`, with caller-supplied `requestId`/`context`) |
| `pagespeed_analyze` | registered tool |
| `analytics_query` | registered tool |
| `analytics_anomalies` | registered tool |
| `compare_engines` | registered tool |

Removing these alias entries changes no behaviour: the registered tool was already the one being called. It also stops this page from counting ten names that could never run.

## Removed names

| Name | Reason |
| :--- | :--- |
| **`sites_get`** | Removed, not deprecated. It dispatched to the **site-list** handler, so a request for one site answered with the whole list. It never returned single-site data, so there is nothing to preserve. Adding a filter to a compatibility shim would be new product behaviour invented at the wrong layer; use `sites_list` with `engine` and filter client-side, or `site_profile` for one site. |

## Why migrate to fluent tools?

1. **Smaller context footprint**: a handful of domain tools instead of dozens of names in an agent's schema window.
2. **Parallel fetch** (`engine: "all"`): Google, Bing and GA4 concurrently.
3. **Structured parameterisation**: `seo_audit`, `analytics_query`, `indexing_submit` take explicit `type`/`action` parameters instead of one name per variant.

## Verification

- `tests/legacy-fallback-dispatch.test.ts` asserts: no alias collides with a registered tool, the ten retired names exist only as registered tools, `sites_get` does not resolve, every remaining alias names a **live registered** replacement, and a deprecated call writes exactly one stderr line while returning byte-identical JSON.
- `tests/fluent-tools.test.ts` executes every remaining mapping in the router.
- Every name in this page was checked against the router map and the registered tool list: all resolve, and none of the 64 deprecated entries points at a tool that does not exist.

Counts on this page are derived from the router source, not maintained by hand.
