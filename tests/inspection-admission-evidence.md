# MCP URL Inspection admission: local verification

## Scope and candidate

Uncommitted local/dev slice on `feat/seo-single-measurement-store`, baseline `5f54341897f292c1ddd6a09aa7d82a4230610f6f`. Other lanes' changes were present and left alone. No commit, push, merge, deployment, provider/auth/customer call, paid request, database drop or container deletion occurred.

Owned source: `src/google/tools/inspection.ts`, `src/tools/fluent/inspection.ts`, new `src/google/tools/inspection-native.ts`. Test fixtures changed in `tests/inspection-batch.test.ts` and `tests/fluent-tools.test.ts`; new tests and this evidence are under `tests/`. Root schema changes were handed to zesty-rhino, not edited by this lane.

## Exported contract

`src/google/tools/inspection-native.ts` exports:

- `InspectionAdmission = { requestId: string, context: Record<string, unknown>, siteId?: string | null }`.
- `InspectionBatchAdmission = { operationId?: string, requestIds?: string[], context: Record<string, unknown>, siteId?: string | null }`. Exactly one identity mode: caller operation UUID or explicit distinct perURL UUIDs aligned with URLs.
- `InspectionRequest` adds exact `property` and `url` to single admission.
- `inspectionBatchAdmissions(property, urls, admission)` returns validated, detached bound requests. Derived UUIDs use the supplied batch operation UUID plus exact property and URL, not array position; subset/reordered retries keep identity. Duplicate URL entries under a batch operation share identity and can dispatch at most once.
- `InspectionNativeClient({apiUrl, apiToken, fetchImpl?})`, with `reserve(request)` and `finish(requestId, outcome, response, error)`.
- `admittedInspection(request, dispatch, nativeClient?)`: use a fake `dispatch(boundRequest)` with real native RPCs for synthetic integration. It does not create IDs.
- `InspectionAdmissionError`: `requestId`, `reason`, `retryable=false`.
- `InspectionEvidenceError`: `requestId`, `rawResponse`, optional `recoveryPath`/`recoveryError`, `retryable=false`.
- `retainInspectionRecovery(request, response, outcome='success', error=null)` writes failure-only recovery evidence. It never retries Google or performs an automatic finish replay.

Google exports remain compatible in argument position, but missing admission now fails closed:

```ts
inspectUrl(siteUrl, inspectionUrl, languageCode='en-US', existingClient?, admission?)
inspectBatch(siteUrl, inspectionUrls, languageCode='en-US', admission?)
```

Fluent handler inputs add `requestId` (single only), `operationId`, `requestIds`, `context`, `siteId`. The Google/all route requires explicit identity/context. Bing-only remains unchanged. Single failure and batch failure output preserve available raw evidence and recovery location. Batch entries expose the perURL `requestId`.

Legacy callers with no identity refuse before auth or dispatch. Manager-owned fallback router now forwards requestId/operationId/requestIds/context/siteId for both inspection aliases; both actual aliases were exercised against final0053 real PostgREST with fake Google, preserving identity and refusing reordered replay. Manager-owned fluent isError signaling now marks admission/evidence/batch errors without losing partial engine/raw diagnostics.

## Native API and evidence rules

Runtime requires explicit `TTS_DATA_API_URL` and `TTS_DATA_API_TOKEN`, following the existing native PostgREST client convention. There is no production default, SQL client, DDL or `SEO_DATABASE_URL`/legacy fallback in this adapter. Root deployment preflight remains a manager responsibility.

Both RPC calls use `Content-Profile: seo`, `Accept-Profile: seo`, `Prefer: tx=commit`, bearer token and redirect refusal. The server must confirm `Preference-Applied: tx=commit`; configure PostgREST `PGRST_DB_TX_END=commit-allow-override`. Missing confirmation, invalid receipt, HTTP/transport failure or reserve denial prevents Google dispatch. Google request retries are disabled explicitly with `{retry:false}`.

Reservation is a separate HTTP transaction and must complete before credentials/client resolution or Google dispatch. Property and URL are passed exactly, without resolver fallback/normalization. Unmapped global property reads pass `site_id=null`; supplied site UUIDs must satisfy the central exact mapping. No site, page, core, archetype or typed observation is invented.

Successful Google raw must finish before return. Unknown transport/auth/client failures finish conservatively as `uncertain`, never refund admission and never replay. Google JSON-object HTTP error bodies are preserved where available. Unconfirmed finish after a response writes an append-only local recovery JSON containing request UUID, exact property/URL/context/site binding, outcome/error and raw response, then throws without dispatch retry. Successfully confirmed native raw is not also spooled.

Recovery directory: absolute `SEO_INSPECTION_RECOVERY_DIR`, otherwise `PI_CODING_AGENT_DIR/runtime/inspection-recovery` (gitignored config runtime), otherwise the user's `.search-console-mcp/runtime/inspection-recovery`. Files use exclusive creation, content hash names, restricted requested mode and file fsync; supported POSIX systems also fsync the directory. No recovery file is deleted. Windows process-exit recovery was verified; Windows Node has no directory-fsync handle here, so sudden machine/power-loss durability is not claimed. If filesystem recovery itself fails, the thrown error retains raw and reports `recoveryError`; no system can promise durable storage through a failing filesystem. Operators must protect/retain this private directory and explicitly reconcile the same finish identity, not rerun Google.

## Final verification

Commands on the final source candidate:

```text
SEO_INSPECTION_LOCAL_POSTGREST=1 pnpm exec vitest run tests/inspection-admission-postgrest.test.ts tests/inspection-admission.test.ts tests/inspection-batch.test.ts tests/fluent-tools.test.ts tests/legacy-fallback-dispatch.test.ts tests/retired-collectors.test.ts --reporter=json --outputFile=tests/inspection-admission-final-results.json
pnpm build
git diff --check -- <owned files>
```

Parent final revalidation result: **53/53 tests passed across six files**, zero failures, on final0053 checksum `e3715e26fb4502cc57097faab7243d53b515c26b838bec52635e5a8ace39e624`; `pnpm build` passed (actual source handler compiled and static copy succeeded). Report: `tests/inspection-admission-final-results.json`. Earlier `pnpm exec tsc --noEmit` passed too.

Tests cover committed reserve ordering, missing API with poisoned SQL DSNs/pools, missing identity/context, policy/cutover/cap denials, replay, invalid receipts, rollback/unconfirmed commit, reserve failure, disabled retries, uncertain transport outcome, raw finish failure, append-only recovery readback, raw HTTP errors, explicit perURL identity, full-batch validation, exact case/query URL preservation, caller context mutation, current fluent single/batch and Bing isolation.

The actual PostgREST suite creates a fresh synthetic DB on the approved `seo-consolidation-audit-db` container (`localhost:55462`, `seo_dev`, `synthetic_only`). It applies 0001–0045 + 0047 + 0053 through the checksummed migration runner. A new own PostgREST v12.2.3 container uses a dynamically allocated loopback port, synthetic JWT and `commit-allow-override`. Fake Google inspects the reservation through an independent PostgreSQL connection before returning its synthetic response, proving reserve is committed before dispatch. No real Google client/auth runs.

Delegated prior retained database: `seo_consolidation_mcp_inspection_1796866656088_8b0bb2` (historical candidate, superseded by parent final rerun).
Own stopped, retained API container: `seo-consolidation-mcp-inspection-api-2e5b3dd1`.
Delegated prior0053 checksum read back from `ops.schema_migration`: `29925c091e2dafa63c244c2e71dc1653e6a065ef7389b53bd0861637dd36b013`. Parent subsequently reran the whole actual suite on a new fresh DB with final0053 `e3715e26fb4502cc57097faab7243d53b515c26b838bec52635e5a8ace39e624`;53/53 passed. Prior retained DB is historical evidence only, not the final schema candidate. Final result artifact SHA-256: `132be8b87da218f5f3258803b1154153568ddc895f1f75dc828408e01a9c1a50`.

Readback: one retained denied reservation; five successful admitted reservations and exactly five private raw rows; two spent uncertain admissions, including a deliberately unfinished raw-persistence failure. Reusing that unfinished UUID was denied as replay with no second fake-provider call. Eight concurrent callers with one UUID admitted exactly one dispatch. Altering property, URL, context or site binding was rejected centrally. Batch reorder replay kept the same UUIDs and never dispatched again.

Earlier retained DB `seo_consolidation_mcp_inspection_1796866273894_88a2fd` used an earlier 0053 checksum; it was not revised or dropped and is not the final evidence.

A separate final compiled-module child-process check used `dist/google/tools/inspection-native.js`, fake native/provider transports and a failed finish. After the writer Node process exited, its parent read the complete raw/binding/outcome from the recovery JSON. Result: PASS. Retained recovery file: `C:/Users/BRENDA~1/AppData/Local/Temp/seo-inspection-process-exit-ZYI85D/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-5d359d126d24a07d01686b95122a03c61b4cb2d47cad63120403a13b0c956745.json`.

## Review, break checks and remaining boundaries

Independent read-only review: `F:/Repos/pi-config/runtime/subagent/2026-12-10-013223-inspection-safety-review`. It identified missing POSIX directory fsync and dropped HTTP-error raw; both were addressed and covered before the final battery. No merge was requested or performed.

Break checks: removing commit confirmation, malformed/mismatched receipts, replay, missing policy/config/identity and poisoned legacy SQL all prevented dispatch. Simulated Google socket failure stayed uncertain and spent even when finish failed. Simulated successful response plus unavailable finish threw rather than returning success, retained the exact raw on disk and in the error, and the real ledger refused redispatch. Invalid batch inputs prevented any first URL from being dispatched.

Not claimed: live Google/auth/provider behaviour, production API credentials/target identity, deployment, power-loss resilience on Windows, canonical typed projections or the overall consolidation's completion. No required gap was silently accepted. Further changes to 0053 require a fresh DB/checksum test rather than amending these retained fixtures.

Source SHA-256 after parent final verification:

```text
inspection-native.ts b2cabc907ed9ca4650d29102beb0bec8db1c74891a5c7a048a27092ddd07f8de
inspection.ts 2a76cf31e68c22b7dcf13d07fe5dcf041ba3059556497ec3b6e004f6046906de
fluent/inspection.ts c625108efd812828b429e050a6c970d895b97be8489a09a4d7a398b10c4e6834
inspection-admission.test.ts a612e4a57b2fdfd61f949d8cec0e95d678da2e96033ac479a1b05716e12a9df9
inspection-admission-postgrest.test.ts 8bc219af16ec43b12077a9bccad0a83353ec778e2e66aba792f7cabeca61d850
inspection-admission-final-results.json 132be8b87da218f5f3258803b1154153568ddc895f1f75dc828408e01a9c1a50
```
