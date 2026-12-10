# Native central profiles (local/dev implementation)

The profile/business MCP surfaces now read and explicitly edit the existing
`tts-data` SEO entities through `SEO_DATABASE_URL`. There is no legacy-store
fallback, shadow profile table, duplicate target list, or periodic profile sync.
Apply tts-data migration `0046_seo_native_profiles.sql` through its migration
runner before using this adapter. Production migration/deployment is not part
of this lane.

## Storage contract

- Identity: `seo.site.domain_id -> core.domains -> core.organisations`. A caller
  must match the exact `gsc_property`; only sites without a GSC property can use
  `sc-domain:<canonical domain>` as their address. Ambiguous mappings fail.
- Operations: `seo.site` owns GA4 property, location, service areas, brand terms,
  status and the new nullable country, language, device and notes columns.
- Business facts: existing `seo.business_profile` owns summary/description,
  services, audiences, goals, exclusions and business terms. New `profile_notes`
  preserves the distinct free-text notes field.
- Competitors: active `seo.competitor` rows. An explicit replacement deactivates
  omitted rows rather than deleting their history; reactivation preserves their
  existing discovery provenance and GBP metadata.
- `trackedQueries`: sorted read projection of `seo.keyword WHERE is_target`.
  This is operational targeting state, not independent proof of human approval.
  Profile edits reject this field even when its value is an empty list. Use the
  canonical keyword decision surface, never promote legacy terms by copying a
  profile list.

Only supplied fields are included in SQL assignments inside a transaction.
Omitted/undefined/null values keep existing facts; `[]` and `''` explicitly
clear arrays/text. Existing human business facts do not become JS read/merge
fallback defaults. Writes lock the existing canonical site, serialising partial
edits. All mutation failures roll back, including invalid review/competitor
values. Canonical organisation/domain and archetype are never invented or
remapped by a profile edit.

## Review evidence

`reviewed_at` remains a date for existing native consumers. Nullable
`reviewed_at_original` stores the original ISO date/timestamp verbatim, including
fractional seconds and timezone, rather than parsing through JS Date and losing
precision. `review_provenance` stores its source evidence. The adapter uses the
original value only while its date and provenance `reviewedBy` match the
canonical review date/reviewer; otherwise it reports the canonical date at date
precision. A same-day native reviewer change therefore invalidates stale exact
evidence. Date-only native rows
remain date-only, with their original `reviewed_by` and `synced_at` exposed as
provenance, not as a newly asserted review.

An explicit review edit assigns source `mcp-explicit-profile-edit`, preserves the
provided original value, and labels both `reviewed_by` and provenance
`reviewedBy` with that editing surface.
Neither this source label nor a stored timestamp independently proves human
approval. Ordinary edits never manufacture a review or replace its timestamp.
A one-time importer must preserve source provenance (including the canonical reviewer in
`reviewedBy`) and original review values,
never replace them with imported/synced time, and never overwrite newer canonical
facts or manual target assignments. Implementing that importer is outside this
lane. Do not call the explicit user-edit adapter for historical imports.

## Deliberate onboarding/lifecycle changes

- `site_profile set` edits only a pre-onboarded canonical site. Missing mappings
  return an actionable error, not an inferred organisation or site archetype.
- `discover` is a read-only Google Search Console property inventory. It reports
  mapped/unmapped properties and keeps existing central GA4/customer identity.
  Automatic GA4 display-name/stream matching and profile creation are retired;
  assign those canonical identities explicitly. Central/Google read failures
  propagate rather than appearing as an empty fleet.
- An unset market reads as empty country/language and undefined device. SERP
  resolution requires explicit central values or per-call overrides. Store
  failures propagate even when overrides are provided; no AU/en/mobile fallback.
- `active: false` pauses a site, retaining measurements. Shared-entity deletion
  is refused; use canonical lifecycle pause/archive management. Archived sites
  are not revived by this compatibility API.

## Verification

Use only a dedicated synthetic local database named
`seo_consolidation_profiles_*`. The tests reject other database names.

In tts-data, apply migrations using `DATABASE_URL=<synthetic URL> pnpm migrate`,
then run `PROFILE_TEST_DATABASE_URL=<same URL> pnpm exec tsx --test
src/db/native-profiles.test.ts`.

In search-console-mcp, run
`PROFILE_TEST_DATABASE_URL=<same URL> pnpm exec vitest run
tests/central-profiles-postgres.test.ts tests/store-profiles-clobber.test.ts
tests/native-profile-discover.test.ts`, then `pnpm build`.

The native profile suite exercises real MCP profile/business handlers, SQL
persistence, exact review timestamps, date-only reviews, canonical target and
competitor projections, omission/empty semantics, rollback, concurrency,
`seo_service` grants, lifecycle refusal and read-only reader enforcement.
Discovery uses synthetic Google responses; no real credentials/API/customer
facts are used. Broader history/target/index retirement remains a separate
integration responsibility.
