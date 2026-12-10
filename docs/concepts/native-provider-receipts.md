# Native provider request receipts (local/dev core)

Paid tools are an ingress to the single central SEO store. This core replaces the
DataForSEO client's legacy meter; high-level wrappers and typed observation
projections are a separate slice. No real provider requests were used to verify it.

Migration 0051 belongs to tts-data. Raw tasks, response bytes and append-only
request events live in `seo_private`, which is absent from the default REST and
GraphQL allowlists. Only `seo_service` has read/insert grants. API/public/Maproom
roles have no schema usage, and consumer roles cannot update or delete evidence.
Production allowlists and deployment have not been inspected or changed here.

## Code contract

`src/dataforseo/receipts.ts` exports:
- `executeDataForSeoRequest(request, {transport, beforeIntent?, write?})`
- `getDataForSeoReceipt(operationId)`
- `getDataForSeoRequest(operationId)`
- `ProviderRequestUncertainError` and `ProviderOperationBindingError`

The request is `{operationId, endpoint, task, context}`. The caller supplies the
stable UUID before dispatch. No replacement operation ID is generated here.
Only the four existing volume/backlink endpoints are allowed. Market-sensitive
requests require explicit location and language, without AU/mobile defaults.
Backlink tasks require explicit canonical domains and bounded limits.

Context is either `{kind: 'global-research', purpose, manifest?}` or
`{kind: 'site', siteId, siteUrl, domainId, organisationId, market?, keywordIds?,
manifest?}`. Site and optional keyword identities must already exist and match
exactly before a new request can dispatch. A global request has no invented site
or collection run. A site volume request declares the exact provider market.
The optional full high-level manifest participates in immutable binding.

The result is `{operationId, replayed, receipt, responseBody, envelope}`.
`getDataForSeoReceipt` returns that shape or null, without dispatch or provider
credentials. `getDataForSeoRequest` returns the exact original request or null;
use it before recomputing a mutable candidate set during enrichment replay.

Receipt fields: version, status (`succeeded`, `provider-error`, `uncertain`),
reason, operationId, HTTP/envelope/task status, providerTaskId, costUsdExact,
chargeState (`reported` or `unknown`) and costEvidence. Nullable costs stay
unknown. Reported zero is distinct from missing cost. The compatibility client's
numeric cost is for display only; canonical accounting uses exact decimal text.

## Dispatch, uncertainty and replay

A central transaction checks identity, schema and receipt privileges, then
commits the bound original request and dispatch intent. Only after COMMIT can
transport run. Credentials are checked before new intent, but replay needs no
provider credentials. Authorisation headers/passwords are never stored.

Operation binding covers exact endpoint, task and context using deterministic
JSON ordering. Same ID with different binding fails before transport. Concurrent
replay sees a pending dispatch and returns uncertainty instead of sending again.
A different ID cannot retry an identical unresolved paid payload, even if its
context/manifest changes. Successful/error replay returns stored status/result.
An explicit new request after a known, completed charge is a separate intent.

There is no provider retry loop. A timeout, invalid response, unknown cost or
post-dispatch persistence failure keeps the original operation identity. Lost
COMMIT acknowledgement is checked by readback. If persistence remains unavailable,
the error carries that stable ID and `retryable: false`; durable intent remains
for recovery. Recovery must not invent a new ID and redispatch.

Every received response is stored as exact bytes, including non-UTF-8/NUL data.
Provider envelope/task errors retain cost independently of result validity.
Cost tokens are parsed without floating-point conversion. Envelope and task costs
are retained separately; an envelope total is never added to its task cost.
Malformed/unknown costs are not converted to zero. Unsafe Unicode in metadata is
omitted or marked unknown while original bytes remain available privately.

## High-level integration requirements

For a multi-call report/prospect request, the first provider request uses the
exact caller operation ID and binds the whole high-level manifest. Every child
uses a deterministic child ID and the same manifest. Replay must hit the anchor
first, so changed site/competitors/options cannot send a new child. The core does
not provide an alternate batch queue or a second collection system.

Typed observations may only be projected from explicit existing site/keyword
and market mappings. Projection must be idempotent by receipt and canonical
identity; a mapping/projection failure must retain the charged raw receipt.
These wrappers/projections are not implemented in this core slice. Existing
wrappers without operationId/context fail before credentials or network.

## Historical usage boundary

`seo_private.legacy_daily_usage_snapshot` preserves original provider, endpoint,
optional-site label, source day, calls and six-decimal cost. Captures are separate
revisions, not individual fabricated paid requests. Original day timezone stays
unknown unless evidenced. A cutover manifest must prevent double counting with
new receipts; summing all capture revisions or overlapping ledgers is invalid.

The old accountBalance helper now refuses explicitly, before any provider call
or legacy query. Fresh provider balance and blended historical/native usage need
a separate cutover contract. This core does not claim high-level paid-tool or
full retirement completion.

## Verification

Use the dedicated synthetic loopback database variable
`PROVIDER_RECEIPT_TEST_DATABASE_URL` for MCP tests. The PostgreSQL section rejects
other database names/hosts.

`pnpm exec vitest run tests/provider-receipt-format.test.ts tests/provider-receipts-postgres.test.ts`

Apply schema through the tts-data runner, then run its
`PROFILE_TEST_DATABASE_URL=<same synthetic URL> pnpm exec tsx --test src/db/provider-request-receipts.test.ts`.
No real credentials, provider requests or customer data are required.
