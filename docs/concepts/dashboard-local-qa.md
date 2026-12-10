> **SUPERSEDED — the MCP reporting dashboard is retired.** Maproom is the reporting surface.
> The dashboard code surface (JSON API, login, session cookie, static bundle) has been removed.
> This page is retained as historical evidence of what was verified while it existed, not as a
> description of current functionality, and nothing here is an instruction to re-enable it.

# Dashboard local QA and manager takeover

**LOCAL/DEV candidate, NOT RELEASE-VERIFIED.** No production data, provider calls, paid calls, real credentials, merge, push, deploy or dependency changes. Overall consolidation is not complete.

Brendan approved taking over from the former manager and continuing actual local authenticated dashboard QA on 10/12/2026. This receipt supersedes the initial dashboard handoff's “browser/server not launched; manager offline” state.

## Candidate and exact changed paths

Current uncommitted candidate in `F:/Repos/pi-config/runtime/worktrees/seo-consolidation-mcp`, branch `feat/seo-single-measurement-store`, base `5f54341897f292c1ddd6a09aa7d82a4230610f6f`.

Dashboard implementation and tests:

- `src/web/api.ts`
- `src/web/central-dashboard.ts`
- `src/web/public/app.js`
- `src/web/public/styles.css`
- `tests/dashboard-api.test.ts`
- `tests/dashboard-ui.test.ts`
- `tests/central-dashboard-postgres.test.ts`

Local-only fixture/containment/verification:

- `scripts/dashboard-dev-fixture.mjs`
- `scripts/dashboard-dev-launch.mjs`
- `scripts/dashboard-dev-guard.cjs`
- `scripts/dashboard-visual-fixture.mjs`
- `scripts/dashboard-http-qa.mjs`
- `tests/dashboard-dev-guard.test.ts`

Documentation:

- `docs/concepts/native-dashboard-verification.md` — initial read-model/grain contract and historical receipt.
- `docs/concepts/dashboard-local-qa.md` — this takeover and actual-candidate receipt.

No lane edits to shared central/profile/writer modules, index/auth/root/transport, other tool handlers, schema migrations, package/lock or native app/Maproom source. Existing other lanes' changes remain uncommitted and untouched.

## Actual packaged local runtime

The launcher runs the real compiled `dist/index.js serve`, not a substitute HTTP handler. Native UI session and MCP bearer auth are unchanged.

- Owned database: `seo_consolidation_dashboard_visual_20261210_0305` at `127.0.0.1:55462`.
- Fresh copied full migration chain: **55/55**, no filtering, repairs or ledger rewrites.
- Snapshot and SHA-256 manifest: `C:/Users/BRENDA~1/AppData/Local/Temp/seo-dashboard-migrations-uUJPmj/`.
- `visual-fixture.json` there records three reserved-domain synthetic sites and independent expected facts: Full SEO, Brand visibility and Unmeasured.
- Runtime: `C:/Users/BRENDA~1/AppData/Local/Temp/seo-dashboard-qa-BaMp2k/`.
- Actual server instance was verified at `http://127.0.0.1:52479/health` with its generated `X-Dashboard-Dev-Instance` header. After final HTTP/source-hash checks, only the owned server PID was stopped; the database and evidence were retained. `final-candidate.json` records this shutdown and the exact served-source hashes.
- Browser used registry-mapped `knight` at `http://localhost:52479`, never the fresh retail-unlocked claim held by another agent.

The launcher supplies an allowlisted environment, fake HOME/USERPROFILE/APPDATA/LOCALAPPDATA, explicit nonexistent dotenv path, poisoned legacy database URL and generated local-only UI/session/MCP authentication. The child purges extra Windows environment metadata and audits its effective environment and fake homedir.

The reviewed QA-only preload forces the product's otherwise host-unspecified listener to `127.0.0.1`. It denies application TCP except the explicit loopback PostgreSQL endpoint, DNS resolution families, UDP send/connect, child processes, workers and all application `fetch`. Original product/auth source was not altered. The guard is a **JavaScript safety boundary for the trusted candidate, not an OS/native-code sandbox or cross-database PostgreSQL ACL**. The separate fixture seeder verifies the owned fresh database/session role and performs all synthetic inserts in one transaction.

The guard's inert regression test proves both PG socket argument shapes are admitted and eleven disallowed transport/process operations are refused, without making a network connection. The actual app audit contains only effective-environment and loopback-listen events: no provider attempt was observed. No automatic scheduler or collector was started. Final actual application audit had zero outbound dispatch attempts; served JavaScript/CSS SHA-256 values exactly matched the final source.

Safety review: `F:/Repos/pi-config/runtime/subagent/2026-12-10-030622-launcher-final-review`. An earlier review found real issues in socket normalization, DNS/process coverage and effective environment reporting; these were repaired before application startup.

## Native HTTP verification

`http-qa-receipt.json` in the runtime records **13 actual HTTP acceptance checks**:

1. Anonymous data API refused.
2. Wrong bearer refused.
3. Anonymous MCP refused, with no tool dispatch.
4. Wrong synthetic local password refused.
5. Native synthetic login returned a Secure, HttpOnly, SameSite=Lax session cookie.
6. Native session read all three synthetic sites with official and unavailable semantics.
7. Native bearer alternative worked.
8. Site detail preserved separate daily/query/page/joint grains and index/full-depth evidence.
9. Brand depth 10 and complete-empty inventory remained independent of unavailable inspections.
10. Archive-only query drilldown was reachable with no fabricated official totals.
11. Collection finish clock retained PostgreSQL microseconds.
12. Unknown property, invalid days and target-list mutation were rejected.
13. Native profile edits preserved changed/empty/omitted/null-identity semantics.

Browser authentication used the product's native bearer alternative with a generated local-only token. Browser password fields were never filled. The CLI's optional cookie-injection command returned “Invalid cookie fields” twice; it was not retried blindly or worked around by weakening product authentication. Native cookie login/readback and security flags were verified through HTTP instead. Clearing the browser's temporary bearer headers and reloading showed the real login screen with data hidden. Headers were cleared before releasing the client.

## Actual browser journeys and persisted state

The real browser, actual API and real owned PostgreSQL were exercised together; no UI response stubs were used.

- Overview: three site cards, unmeasured portfolio totals explicitly unavailable; known Full SEO values remained 25 clicks / 500 impressions, unaffected by deliberately later failed 100x observations.
- Full detail: 500 dimensionless site impressions, 150 query-marginal impressions and 200 page-marginal impressions were displayed separately. An older query-page intersection series remained separate and reachable.
- Current query drilldown: 15 official clicks, 150 official query impressions and independently labelled historical intersection charts.
- Archive-only drilldown: all official statistics unavailable; two historical charts and the original-case historical page association remained reachable.
- Range control: 28 days deliberately excluded the older archive without replacing it with official totals; 90 days restored it.
- Index: 1 indexed of 2 fresh measured inspections, 1 stale inspection and 1 never-inspected discovery. Complete sitemap snapshot had 3 URLs; brand site's explicit complete-empty generation had 0; unmeasured site had no complete generation. These were not labelled whole-site index certification.
- Competitors: current exact market and capture depth 50 on Full SEO; depth 10 on Brand visibility. Unknown-market/depth archive remained distinct and never became rank 51.
- Selection UI: read-only canonical SEO targets and separate monitored brand query; no target, monitoring or programme inputs in the ordinary profile form.
- Profile form: changed note and service area saved and refetched with “Profile facts saved.” Clearing them saved `''` and `[]`; unchanged country stayed `au`.
- Persisted SQL readback after browser saves: `is_target=true`, `is_monitored=false`, goal **7** and original owning page unchanged. Final note was `''`, service areas `[]`, country `au`; invalid competitor URL save was rejected and configured competitor count remained 0.
- Invalid competitor submission showed the real API validation message and re-enabled Save.
- Cards were keyboard-focused and Enter opened the Brand visibility site.
- No uncaught browser application errors were reported during the verified journeys. Removing auth showed the login screen, not data.

All figures above are synthetic fixture expectations, not client or commercial measurements.

## Visual review

The existing layout was retained. A screenshot-only independent reviewer examined before/after desktop and mobile evidence; this was not a redesign or an automatic commit/stash of other lanes' dirty work.

| Finding | Evidence and scoped correction | Verification |
| --- | --- | --- |
| High: mobile body overflow | Before: document width 523 at a 375 viewport; long header and fixed grid minima escaped the screen. Responsive header wrapping/grid minima and long-value handling were corrected. | Live viewport checks at 375, 768, 1024 and 1440 had no body horizontal overflow. Before/after screenshots retained. |
| Medium: reporting buried beneath raw metadata | Ordinary profile facts and source evidence now use disclosure; source coverage/status use named columns instead of raw array JSON. | Actual browser disclosure opened with independent grain names and six-digit clocks intact. |
| Medium: competitor context squeezed into narrow columns | Current market and capture depth are visible above a compact domain/appearance/position table; historical unknown context remains separately labelled. | Full and brand screenshots/readback show 50 versus 10. |
| Medium: form save feedback absent | Explicit saving/disabled state, success notice and validation recovery added. | Actual browser saves, refetch, invalid save and persisted SQL readback passed. |
| Medium follow-up: raw index records too dense | Fresh measured counts and complete-snapshot summary stay visible; raw inspection/inventory records moved behind their own disclosure. | VM regression and final live desktop/mobile screenshots pass; source disclosure exists and is initially closed. |
| Medium follow-up: rounded flat-series axis ticks repeated | Tick precision now follows tick interval; axis label font increased from 10 to 12 SVG units. | Five-distinct-label regression passes; controlled old-label mutation produces fewer than five, proving detection. Final live archive ticks are 10.8, 11.4, 12.0, 12.6 and 13.2; rendered style is 12px. |

Screenshot-only review at `F:/Repos/pi-config/runtime/subagent/2026-12-10-032753-visual-final-check` graded the earlier corrected candidate desktop C→B+, mobile D→B and evidence-label clarity A−. These are subjective visual grades, not compliance or production-readiness scores. The two follow-up findings above were identified by that review and subsequently fixed, tested and verified live.

Screenshots in the runtime's `screenshots/` directory include:

- `overview-before.png`
- `detail-before.png`, `detail-mobile-before.png`
- `detail-final.png`, `detail-mobile-final.png`, `overview-mobile-final.png`
- `brand-detail.png`, `archive-query.png`
- `unauthenticated-login.png`
- `detail-reviewed-final.png`, `archive-reviewed-final.png`, `mobile-reviewed-final.png` — final follow-ups verified after the lease became available.

**No remaining scoped browser/design gap.** The other agent's fresh browser lease was respected. On its release, the final follow-ups were inspected in a new SEO tab; the existing NetworkLab tab was preserved and reselected. Final mobile readback was 375 viewport / 360 document width, source details initially closed, axis font 12px, and no uncaught application errors. Temporary dev headers were cleared and the new SEO tab alone was closed before releasing the client. Dense internal data typography and wider product redesign are not part of this lane.

## Focused automated candidate battery

Current candidate evidence: **8 files / 81 tests passed**, zero skipped, plus TypeScript build/static copy, JavaScript syntax and scoped diff checks. The scoped full run was followed by an affected UI rerun (**14/14 passed**) for the final label/disclosure/tick repairs; matching independent unchanged results were retained rather than rerunning an unrelated battery. Native read-model PostgreSQL tests use a separate owned `seo_consolidation_dashboard_20261210_0215` database, leaving the visual fixture's three-site population deterministic.

The eight files are dashboard API, dashboard UI, dashboard PostgreSQL, dev guard, central configuration, established rank history, established index coverage and profile-clobber regressions. The full unrelated provider/legacy-v2 suite was not substituted for this scoped battery. This is not the project's release pipeline.

Break checks included superseded successes, newer failed 100x observations, wrong markets/depth programmes, unknown-market cache, newer partial inventory, invalid profile fields, denied auth and controlled old chart-tick mutation. None was accepted as valid current/official evidence.

## Other lane receipts and remaining wider obligations

Read-only reconciliation: `F:/Repos/pi-config/runtime/subagent/2026-12-10-032109-integration-receipts`.

- Native-index continuation receipt: **33/33 passed, zero skipped**, fresh full 55 chain; the seven formerly skipped index checks are now enabled.
- Shared native/MCP inspection rehearsal: **81 inventory URLs**, unchanged **20-page grading sample**, **100 successful raw responses**, **79 independent broad successes** and exactly **3 remaining shared admissions**. All dispatches were synthetic callbacks; zero external provider calls.
- Both native-index receipts' 0053 checksum matches current schema: `e3715e26fb4502cc57097faab7243d53b515c26b838bec52635e5a8ace39e624`.
- MCP inspection source receipt records **53/53 passed** and matching source hashes.
- Earlier profile and provider-core receipts remain evidence for their own scopes, not proof of a single final integrated release. Fresh offline provider reconciliation additionally passed **7 files / 242 tests** in a sanitized fake-home child with both database URLs poisoned: native volume/backlink wrappers, receipt tool/format, typed-fact parsers, scope contract and backlinks tools. Provider and storage boundaries were explicitly mocked; no provider/network call or actual 0052 PostgreSQL boundary was exercised. Evidence: `F:/Repos/pi-config/runtime/subagent/2026-12-10-033526-provider-receipt-check`.
- Provider documents still describe some now-existing wrappers/projections as unimplemented. Their actual 0052 PostgreSQL tests require a different pre-approved fixture-name prefix; this dashboard lane did not weaken those guards or create a non-dashboard database. Final real wrapper/0052 and historical-usage/account-balance handoff reconciliation remains wider work.
- **APP dependency-lock gap subsequently resolved with Brendan's explicit approval:** root `package-lock.json` now matches the existing `pg ^8.23.1` / `@types/pg ^8.23.1` manifest, preserving `saxes`. Exact final lockfile installed 107 packages in an isolated fake-home snapshot; clean build/typecheck passed, with 115 synthetic tests passed and 43 opt-in cases explicitly skipped. This separate mechanical task did not alter APP source or manifests. Receipt: `F:/Repos/pi-config/runtime/worktrees/seo-consolidation-measurement/apps/site-measurement/docs-clean-install-verification.md`. No release/production verification is inferred.
- Production still requires separately approved canonical SQL/API same-target readback, confirmed `tx=commit` support and explicit admin cutover policy. Policy remains empty by default; no automatic activation or production action occurred.

## Repeat local setup

The helpers export functions deliberately; no hidden startup or dotenv loading occurs in them. Choose a new lowercase database suffix: bootstrap refuses existing database reuse and never drops/resets anything.

```js
// Run using node --input-type=module from this worktree, after the normal build.
import { bootstrapDashboardFixture } from './scripts/dashboard-dev-fixture.mjs';
import { seedDashboardVisualFixture } from './scripts/dashboard-visual-fixture.mjs';
import { launchDashboardDev } from './scripts/dashboard-dev-launch.mjs';
const target = 'postgres://seo_dev:synthetic_only@127.0.0.1:55462/seo_consolidation_dashboard_new_suffix';
const migration = await bootstrapDashboardFixture(target);
if (migration.failure) throw new Error(JSON.stringify(migration.failure));
const fixture = await seedDashboardVisualFixture(target);
const runtime = await launchDashboardDev(target);
// Persist fixture in TEMP, then pass its path and runtime.stateFile to runDashboardHttpQa.
```

Do not inherit application secrets or start `dist/index.js` directly for this rehearsal. Use the reviewed launcher, a current build and only the explicit owned synthetic target. Synthetic auth state stays in TEMP and is not a reusable real account credential or browser profile export.
