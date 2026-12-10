> **SUPERSEDED — the MCP reporting dashboard is retired.** Maproom is the reporting surface.
> The dashboard code surface (JSON API, login, session cookie, static bundle) has been removed.
> This page is retained as historical evidence of the read model that existed, not as a
> description of current functionality.

# Native central dashboard lane — local/dev receipt

Historical initial read-model receipt, not overall migration completion. **Historical: the
dashboard was later retired in favour of Maproom, so this receipt describes a surface that no
longer exists.** The source-grain contracts below remain applicable to the central store.

## Scope and candidate

- Worktree: `F:/Repos/pi-config/runtime/worktrees/seo-consolidation-mcp`
- Branch: `feat/seo-single-measurement-store`; starting commit `5f54341897f292c1ddd6a09aa7d82a4230610f6f`.
- All lane changes are uncommitted. Shared in-flight work was left in place. No merge, push, deploy, production/customer data, provider calls, paid calls or authentication were used.
- The pre-existing audit container had exited during the Daybook restart. It was restarted, not recreated. Only a newly created database named `seo_consolidation_dashboard_20261210_0215` was written. No database was dropped or reset.

Exact lane paths:

1. `src/web/api.ts`
2. `src/web/central-dashboard.ts` (new)
3. `src/web/public/app.js`
4. `src/web/public/styles.css` (textarea styling only)
5. `scripts/dashboard-dev-fixture.mjs` (new)
6. `tests/dashboard-api.test.ts` (new)
7. `tests/dashboard-ui.test.ts` (new)
8. `tests/central-dashboard-postgres.test.ts` (new)
9. `docs/concepts/native-dashboard-verification.md` (this receipt)

No changes to index/auth/root routing, shared central/profiles/writer modules, collector/tool handlers, schema migrations, package/lock, native app or Maproom source.

## Read contracts and evidence

| Entry / panel | Native source and grain | Meaning / limits |
| --- | --- | --- |
| Overview and official site trends | `seo.obs_search_performance_daily`, dimensionless GSC web daily totals | Successful runs filtered before latest selection per site/date/exact property/search type. No marginal or joint substitution. Missing totals are null; explicit zero rows remain zero. |
| Top queries, query drilldown, movers | `seo.obs_search_performance_query`, query/date/device/country marginals | Successful runs filtered before latest selection on the existing natural key. Marginal slices aggregated independently; anonymous queries remain excluded, so these are not property totals. Movers split dates actually observed. |
| Top pages | `seo.obs_search_performance_page` joined to the exact canonical page identity | Independently latest successful page/date/device/country marginals. Never reconstructed from query-page intersections. |
| Historical site/query charts, historical query list, ownership pages | `seo.obs_search_performance_query_page_latest`; query drilldown reuses `readCentralRankHistory` | Separate labelled date-query-page intersection series. Old query history remains clickable even if official marginals cover fewer dates. Never unioned with official totals. |
| Index states and problems | `readCentralIndexCoverage`, `seo.index_status_current`, `seo.url_discovery_current` | Fresh measured inspections, stale and never-inspected unknowns, historical-known discoveries. Not whole-site certification or current intended cohort membership. Imports do not enrol native grading pages. |
| Current sitemap snapshot | `seo.sitemap_inventory_generation_current` + entries | Only complete generations; explicit complete-empty generation is zero URLs, missing generation is null. Newer partial generations do not replace current complete inventory. Snapshot display is independent of inspection availability. |
| Current competitors | `seo.serp_position_market_checked`, linked `seo.obs_serp_result` and exact capture page | Latest successful coherent check per keyword/depth within the requested window, matching current explicit market and programme. Full depth 50 and brand-monitoring depth 10 remain separate. Same parent/generation/property/query/market/site/page provenance is required. No absent result becomes rank 51. |
| Competitor archive | Latest `historical-cache` result per exact property/date/query/location/device/reported-position slot | Unknown market/depth stays archive-only. Source-slot revisions resolve before counting appearances; no historical absence or decline inference. |
| `/api/sync-state` and detail status | `seo.collection_run` | Recent actual central collection attempts/status/outcome/evidenceRows. This endpoint is not a restored operational cursor or a provider-quota endpoint. |
| Profiles / selections | Native `listProfiles`, `getProfile`, `upsertProfile` behind exact `seo.site.gsc_property` admission | Read-only canonical targets and separate monitored queries/programme scope. No property/domain prefix aliases, onboarding, identity edits or deletion. |

The current dashboard helper intentionally does not use `mineCandidates` for displayed official query metrics: its explicitly labelled archive fallback is useful for candidate mining, but this UI exposes both series independently instead of selecting a hybrid/fallback. Established history and index readers are reused where their contracts fit.

### Clocks

- GSC `collected_at` is a measurement collection/restatement clock, not proof that a collector is operationally fresh. Per-grain coverage reports source clock, observed dates, row counts and boundaries independently.
- Joint `captured_at` is the source-store snapshot clock for imports, not migration arrival and not invented original API time. The established query history reader returns this distinction in its measurement metadata.
- New dashboard SQL casts PostgreSQL timestamps to text, retaining original microseconds; it does not pass those original clocks through `pg` Date normalization.
- Index policy classification reuses the existing helper's 30-day policy. Its derived policy `asOf` and summary fields are not original source timestamps. The dashboard additionally returns `sourceClocks` with exact text inspection evidence/snapshot/Google-crawl values and restores exact text clocks in returned URL rows. Google last crawl is not collection finish time.
- `collectionStatus.finishedAt` is the actual run finish clock, separately labelled from Google crawl and import time.
- Profile review/date/created/updated projections retain the existing shared profile adapter's semantics; that shared adapter was not rewritten by this lane.

### Profile editing and validation

The small native form submits changed ordinary facts only. Unchanged fields are omitted; cleared text sends `''`, cleared lists send `[]`. API null ordinary fields retain facts; null identity fields are removed before the native writer, preserving retain/no-op semantics. The form never round-trips the full profile.

`trackedQueries`, `monitoredQueries`, `measurementMode`, review provenance and managed timestamps are rejected as edits. The read-only lists direct operators to `keyword_decide` and `keyword_monitor`; profile edits cannot activate targets or default goal 5. Existing native canonical onboarding/lifecycle guards remain authoritative. API input types, unknown fields, days, reviewed dates and canonical competitor-domain syntax are validated. Missing exact sites return 404; unknown routes/methods remain 404; central failures propagate rather than becoming legacy fallback or fabricated zeros.

## Verification performed

Full migration bootstrap succeeded from a fresh copied SQL snapshot, all 55 migrations in order, without filtering or ledger edits:

- Snapshot directory: `C:/Users/BRENDA~1/AppData/Local/Temp/seo-dashboard-migrations-bFGTgM`
- `sha256-manifest.json` records each copied filename, byte length and SHA-256.
- `bootstrap-report.json` records all 55 applied filenames and `failure: null`.
- PostgreSQL target: owned loopback audit container, port 55462, synthetic `.example` / `.test` rows only.

Final focused battery: **7 test files, 78 tests passed** (10/12/2026; final test edits rerun before handoff):

- `tests/central-dashboard-postgres.test.ts`: 12 real PostgreSQL cases; independent grains; older successful restatement plus newer failed 100x rows; old independent history; exact case/property identity; missing vs complete-empty and nonempty sitemap snapshots; partial snapshot rejection; fresh/stale/never-inspected counts and no grader enrollment; original microseconds; historical SERP slot restatements; actual coherent current top-50 and brand top-10 parents/results; newer failed and wrong-market rejection; real native profile persistence and retained goal 7; explicit daily zero.
- `tests/dashboard-api.test.ts`: input/error/404 contracts, null/zero handling, null daily positions, omission/empty/null identity semantics, read-only selections, missing central configuration propagation. Legacy store is poisoned at import.
- `tests/dashboard-ui.test.ts`: synthetic VM/element-stub UI contracts; independent official/archive charts; gap handling; source escaping; readonly selections; historical drilldown; fresh measured denominators; independent sitemap display; changed-only form payload; save/refetch, validation failure and expired-session code paths.
- Existing affected regressions: `central-store-config`, `central-rank-history`, `central-index-coverage`, `store-profiles-clobber`.
- TypeScript build and static copy passed: `node node_modules/typescript/bin/tsc && node scripts/copy-static.mjs`.
- JavaScript syntax and scoped diff whitespace checks passed.
- Static scoped dependency scan: no legacy store import or SQL reads from `rank_daily`, old `url_status`, old `url_discovery`, `serp_daily` or `sync_state` in the API/new helper.

Break note: the tests deliberately supplied superseded successes, later failed observations with 100x traffic, a later failed SERP capture, another current market, top-10 visibility on a full programme, an unknown-market cache and a newer partial sitemap. None could replace or inflate the admitted official/current evidence. Attempts to edit target/monitoring fields and canonical identities were rejected before the native writer. Reviewer-reproduced defects in null-position weighting, null identity retention and independently complete inventory display were fixed and covered with regressions.

Independent read-only review: `F:/Repos/pi-config/runtime/subagent/2026-12-10-023123-dashboard-review`. Initial UI lane: `F:/Repos/pi-config/runtime/subagent/2026-12-10-020023-dashboard-ui`. The first PostgreSQL child was interrupted by the restart; its partial bootstrap helper was inspected, and parent-owned full-chain/database verification was performed afterwards.

## Repeat locally without a server

Run from this worktree. No environment file, Google credential, auth session or provider connection is needed. The bootstrap helper imports only Node built-ins and `pg` and accepts only the named synthetic loopback connection.

```sh
# Choose a NEW suffix: bootstrap refuses an existing database, never drops/resets it.
node --input-type=module -e "import {bootstrapDashboardFixture} from './scripts/dashboard-dev-fixture.mjs'; await bootstrapDashboardFixture('postgres://seo_dev:synthetic_only@127.0.0.1:55462/seo_consolidation_dashboard_REPLACE_WITH_NEW_LOWERCASE_SUFFIX')"

# Existing owned verified database; tests create new randomly identified synthetic sites per run.
SEO_DASHBOARD_TEST_DATABASE_URL=postgres://seo_dev:synthetic_only@127.0.0.1:55462/seo_consolidation_dashboard_20261210_0215 node node_modules/vitest/vitest.mjs run tests/central-dashboard-postgres.test.ts tests/dashboard-api.test.ts tests/dashboard-ui.test.ts tests/central-store-config.test.ts tests/central-rank-history.test.ts tests/central-index-coverage.test.ts tests/store-profiles-clobber.test.ts

node node_modules/typescript/bin/tsc && node scripts/copy-static.mjs
node --check src/web/public/app.js
```

The integration test checks the loopback dashboard-only database name, explicitly sets `SEO_DATABASE_URL` to that target and poisons legacy `DATABASE_URL` with loopback port 1. It does not start the application server. PowerShell users can set `$env:SEO_DASHBOARD_TEST_DATABASE_URL` before the same Node command instead of the shell assignment.

## Original handoff gaps / limits (historical; see takeover receipt for current state)

- **Actual authenticated HTTP server and real browser UI have NOT been launched or visually verified.** Handler-level API, SQL and VM tests are not an auth/root-route end-to-end claim. Existing auth/root implementation was not changed.
- Manager must review a dev launcher before running the actual candidate: explicit allowlisted environment only, fake HOME/APPDATA, no inherited credential/env-file lookup, loopback SEO URL, poisoned legacy URL, loopback listener and synthetic local authentication. This lane proposes the contract but supplies no unreviewed server launcher.
- Manager owns actual candidate UI QA for overview, separate official/history charts, historical query drilldown, index and sitemap states, top-10/top-50 competitor labels and native profile save/empty/omitted behavior. Check narrow viewport and long metadata/list values.
- Run **design-review** after actual candidate UI QA; no visual polish claim is based on VM strings/build alone.
- No whole unrelated provider suite or stale legacy-v2 database suite was run. No live provider or quota check occurs on dashboard load.
- The original manager was offline and the initial DM could not be delivered. Brendan subsequently authorised takeover; no resumed-manager pickup is needed. Current integration obligations are recorded in `dashboard-local-qa.md`.
- No release, migration completion, production correctness or production-data verification claim is made.
