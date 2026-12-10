# Native central profile lane verification

Candidate: uncommitted lane-owned changes in SEO consolidation worktrees.
Baseline MCP origin/main 5f54341; data origin/main 4a1b540. No commits, merges,
pushes, deployments, production reads/writes, paid collection or real customer
tests performed. Other agents' changes were preserved.

## Files owned by this lane

MCP:
- src/store/profiles.ts — canonical read projection and omission-safe transactional edits
- src/store/central-writer.ts — same central URL, default read-only pool, explicit write transactions
- src/store/discover.ts — read-only canonical mapping inventory
- src/tools/fluent/profiles.ts — actionable onboarding/discovery responses
- tests/central-profiles-postgres.test.ts — 17 real Postgres integration cases
- tests/store-profiles-clobber.test.ts — 4 native regression cases
- tests/native-profile-discover.test.ts — 5 synthetic Google/discovery cases
- docs/concepts/native-central-profiles.md — storage/API semantics and deliberate changes
- docs/concepts/native-profiles-verification.md — this handoff

Data:
- db/migrations/0046_seo_native_profiles.sql
- src/db/native-profiles.test.ts
- docs/native-profiles.md

No edits to manager central.ts, startup guards, history/targets/report implementation,
or cosmic migration0045/importer.

## Dev evidence

Dedicated local database: seo_consolidation_profiles_lemur, port 55462,
synthetic-only credentials supplied in the brief. Database/fixtures retained;
no existing database dropped. Production data migration is explicitly out of scope.

1. tts-data: DATABASE_URL=<synthetic URL> pnpm migrate
   - Fresh numbered chain 0001–0046 applied through repository runner.
2. tts-data: PROFILE_TEST_DATABASE_URL=<same URL> pnpm exec tsx --test src/db/native-profiles.test.ts
   - 4 passed: nullable/no-default schema, review precision/provenance types,
     service grants/no canonical identity INSERT privilege, checksum-safe rerun.
3. tts-data: pnpm typecheck — passed.
4. MCP: PROFILE_TEST_DATABASE_URL=<same URL> pnpm exec vitest run tests/central-profiles-postgres.test.ts tests/store-profiles-clobber.test.ts tests/native-profile-discover.test.ts tests/seo-profile-keywords.test.ts tests/backlinks-tools.test.ts tests/seo-audit-canonical.test.ts tests/seo-report-archive-warning.test.ts
   - Final run: 7 files, 50 tests passed.
5. MCP: pnpm build — passed on final candidate.
6. MCP: git diff --check -- src/store/profiles.ts src/store/discover.ts src/tools/fluent/profiles.ts tests/store-profiles-clobber.test.ts — passed (only autocrlf notices).

Real MCP profile/business handlers round-trip through actual Postgres; no mocked
store boundary. Read projection uses native keyword/competitor entities and
canonical organisation/domain identity, not a legacy profile table. Missing
legacy table asserted; exact timezone/microsecond timestamp round-trip asserted.
The seo_service role case demonstrates intended DML works without canonical
identity creation or DDL grants. Non-review edits preserve original human facts,
review date and reviewer. Explicit empty arrays/text clear only supplied fields.
Concurrent partial edits preserve both changes. Replacing competitors preserves
existing discovery provenance and deactivates rather than deletes omitted rows.

Break checks: missing SEO_DATABASE_URL rejects reads/writes/SERP resolution;
invalid identity, target mutation, forged provenance and shared-site deletion
are rejected. Malformed review/competitor input rolls back preceding writes.
Read pool rejects UPDATE even with fixture-owner credentials. Unset market has
no AU/en/mobile default. Duplicate discovered mappings fail before network I/O.
A changed same-day canonical reviewer invalidates stale exact review evidence.

An independent read-only child review found two issues (same-day review evidence
and duplicate discovery mappings); both were fixed and covered by the final run.
Review transcript: runtime/subagent/2026-12-09-234052-native-profile-review in
pi-config (not this repo).

## Remaining integration obligations

This is lane-scoped local/dev verification, not full consolidation completion.
The manager still owns keyword_decide/report migration, startup/legacy database
retirement guards, periodic-sync retirement, history/index/measurement integration,
full integrated battery, and any future production import/deploy decision.

Historical profile import must not call the explicit user-edit adapter: preserve
newer canonical/manual facts and original source review provenance, including
reviewedBy matching the canonical reviewer, without replacing dates with import
time. No historical profiles were imported in this lane. Discovery's Google
boundary is tested with synthetic API responses, not live credentials; automatic
GA4 guessing and inferred customer/site onboarding were deliberately retired.
