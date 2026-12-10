/**
 * Permanent tombstone: the retired legacy SEO store.
 *
 * This module used to own a second, private Postgres schema — site_profile,
 * rank_daily, serp_daily, url_discovery, url_status, quota_usage, api_spend,
 * backlink_daily, sync_state, keyword_candidate and keyword_target — created on
 * demand from `DATABASE_URL` behind a lazily-built pool that mirrored the
 * canonical store. Two stores meant two truths: a sync could succeed against
 * this one while the reader answered from `seo.*`, and a missing `SEO_DATABASE_URL`
 * silently fell back to it.
 *
 * Every read and write now goes through the one central adapter
 * (`src/store/central.ts`), whose schema belongs to tts-data migrations and whose
 * role is `seo_service`. The DDL, the pool, the transaction helper and the sync /
 * backfill collectors built on them have been deleted.
 *
 * The four storage entrypoints below survive ONLY as throwing stubs, so that a
 * caller we missed fails loudly and identically instead of silently reviving the
 * old store or finding a fresh connection. They must never be implemented again.
 *
 * `toDomain` is kept because it is a pure string helper, not storage.
 */

export type QueryParam = unknown;

const RETIRED =
    'Legacy SEO storage is disabled permanently. This operation needs its canonical adapter; ' +
    'no DATABASE_URL fallback, legacy pool or schema initialisation is permitted.';

/** Permanent tombstone: omitting central configuration must not revive the old store. */
export function getConnectionString(): string {
    throw new Error(RETIRED);
}

/** Removed pool. Any surviving caller is a defect, not a configuration problem. */
export function getPool(): never {
    throw new Error(RETIRED);
}

/** Removed on-demand DDL. Schema is owned by tts-data migrations. */
export function ensureSchema(): never {
    throw new Error(RETIRED);
}

/** Removed query plumbing. Callers must use `centralQuery`. */
export async function query<T = unknown>(_text: string, _params: QueryParam[] = []): Promise<T[]> {
    throw new Error(RETIRED);
}

/** Bare registrable host from a GSC property string or URL. */
export function toDomain(value: string): string {
    return value
        .replace(/^sc-domain:/, '')
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .toLowerCase()
        .replace(/^www\./, '');
}
