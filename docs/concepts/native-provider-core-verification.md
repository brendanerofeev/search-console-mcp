# Provider receipt core verification

Uncommitted lane-owned candidate, local/dev only. No provider network requests,
real credentials, customer-data tests, production writes, deployments, merges or
pushes occurred. Existing profile import receipts/files were preserved.

## Files

MCP:
- src/dataforseo/receipts.ts
- src/dataforseo/receipt-format.ts
- src/dataforseo/client.ts
- src/store/central-writer.ts (idle-error listener and rollback error preservation)
- tests/provider-receipt-format.test.ts
- tests/provider-receipts-postgres.test.ts
- docs/concepts/native-provider-receipts.md
- docs/concepts/native-provider-core-verification.md

Data:
- db/migrations/0051_seo_provider_request_receipts.sql
- src/db/provider-request-receipts.test.ts

The volume/backlink wrappers and typed observation projections are not part of
this core receipt. They still fail before credentials/network without a stable
operationId and explicit context. The obsolete accountBalance helper refuses
explicitly until historical/native usage cutover is implemented.

## Environment and commands

A prior migration run on seo_consolidation_profiles_lemur correctly refused a
checksum change in another lane's still-unmerged draft 0047. That database was
left intact. A fresh dedicated database,
seo_consolidation_profiles_provider_lemur_v1, was created on loopback port 55462
using the synthetic-only credentials supplied in the brief. No database was
dropped or checksum overridden.

The tts-data runner applied the fresh numbered chain through 0051 (0050 was
reserved by another lane but not yet present). No application DDL was used.

Final MCP command:

PROVIDER_RECEIPT_TEST_DATABASE_URL=<synthetic URL> PROFILE_TEST_DATABASE_URL=<same URL> pnpm exec vitest run tests/provider-receipt-format.test.ts tests/provider-receipts-postgres.test.ts tests/central-profiles-postgres.test.ts tests/central-keyword-decisions.test.ts tests/backlinks-tools.test.ts

Result: 5 files, 84 tests passed. The two provider files contain 43 cases,
including 18 real-Postgres/synthetic-transport cases. No provider test was skipped
in this final run. Native profile/keyword/backlink regression coverage also passed.

`pnpm build` passed on the final candidate. Scoped `git diff --check` passed,
with only the repo's autocrlf notice.

Data command:

PROFILE_TEST_DATABASE_URL=<same synthetic URL> pnpm exec tsx --test src/db/provider-request-receipts.test.ts

Result: all 3 schema/grant/grain tests passed. `pnpm typecheck` passed.

## What was exercised

- Independent SQL connection confirmed committed dispatch intent before injected
  transport could run. Exact original body/context and raw response bytes round-trip.
- Arbitrary sub-cent decimal costs preserve original numeric tokens and exact
  decimal accounting without floating-point conversion or task/envelope double count.
- Same-ID replay, including after credentials are removed, returns stored data
  and makes no new request. Full high-level manifest changes fail binding first.
- Concurrent same-ID replay returns in-flight uncertainty while only the first
  transport runs. An identical unresolved payload cannot be retried under a new
  ID, even if the caller changes its context.
- HTTP, envelope and task errors preserve response/cost independently of success.
  Missing cost stays unknown; zero stays a reported zero.
- Actual PostgreSQL response INSERT failure was injected with a read-only
  transaction. The original dispatch survives and an uncertainty event retains
  received raw bytes and known cost, without another transport call.
- A simulated lost COMMIT acknowledgement is resolved by real readback. A
  persistent post-dispatch storage failure raises a stable-ID uncertainty error;
  later readback sees durable intent and still refuses redispatch.
- Exact canonical site/core/keyword mapping is required before new site dispatch.
  Global research creates no synthetic site, run or keyword observation.
- The intended seo_service role can use the adapter while public/API/Maproom
  roles cannot access the private schema. Default source API allowlists exclude
  that schema. Actual production API deployment/privacy was not tested.
- Raw credentials/Authorization headers are absent from stored request context.
  Unported client calls and old balance blending fail before network.

## Review and break evidence

Independent review found three bugs: unsafe provider strings could make jsonb
metadata unwritable and lose the received response; slash-containing JSON keys
could spoof a reported task cost; Unicode collation could make canonical hashes
insertion-order dependent. All were fixed and independently rechecked.

The regression explicitly reproduces real PostgreSQL rejection of the old unsafe
metadata, then proves the corrected adapter stores the exact raw bytes and known
envelope cost. A forged root key named tasks/0/cost now remains unknown/uncertain
and cannot unlock a new-ID retry. Reordered distinct Unicode keys replay without
another transport call. No tests weakened these cases into plausible empty facts.

Review transcripts under pi-config runtime/subagent:
2026-12-10-002813-provider-receipt-review and
2026-12-10-003828-provider-receipt-recheck.

## Remaining delivery scope

Next slice owns volume/backlink wrappers, anchor/child manifest forwarding and
native fact persistence, with manager-reserved migration 0052 for receipt/market
identity and unmapped bid/competition fields. Account balance/native usage cutover
and one-time api_spend/backlink_daily import remain outstanding. Legacy counters
must retain original aggregate grain, not invented per-call timestamps/receipts.
This report does not claim high-level paid tools or full retirement complete.
