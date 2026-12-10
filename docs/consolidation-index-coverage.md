# Central cached index coverage

`indexCoverageHandler` delegates only to `src/seo/index-coverage.ts`, using the dedicated read-only `SEO_DATABASE_URL` pool. It issues one central statement snapshot over `seo.index_status_current` and `seo.url_discovery_current`. It does not call Google, spend quota, create schema, or fall back to legacy storage.

The first slice requires tts-data 0047. Fresh inspection policy is 30 days. Top-level inspection/status totals, state groups and `urls` are consistently fresh-only. Stale/unknown-age history goes in `historicalKnown`, `staleInspections` and `historicalUrls`, explicitly not current defects. Never-inspected discovery is separately unknown. `discovered` describes accumulated historical-known discovery, not a current sitemap denominator. `evidenceAvailable:false` exposes missing exact-property evidence.

`lastSync` is the latest retained non-future original inspection-record timestamp, also labeled `freshness.lastInspectionRecordedAt`. It is neither rank-archive sync nor Google's last crawl. Raw Google coverage detail is retained separately from normalized state; state filtering accepts either. Exact URL-prefix property identities stay distinct from domain properties.

Imported cache rows are not native grading samples and create no page entities. Old native history without exact property provenance is not silently relabeled using current site configuration. Full intended sitemap inventory and broad new/stale budgeted collection remain future required consolidation work.

Checks: `tests/central-index-coverage.test.ts` (unit policy/failure contract) and `tests/central-index-coverage-postgres.test.ts` with `INDEX_EVIDENCE_TEST_TARGET=<isolated loopback seo_consolidation_* DSN>` (actual handler/SQL/fallback prohibition). PostgreSQL integration is explicitly skipped when the test target is absent. The site-measurement fixture separately exercises native provider-mock → actual local PostgREST → PostgreSQL, followed by the MCP cached read in the same synthetic store.
