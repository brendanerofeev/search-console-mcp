import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { closeCentralPool } from '../src/store/central.js';
import { centralWrite, closeCentralWriter } from '../src/store/central-writer.js';
import { rankHistoryHandler } from '../src/tools/fluent/tracking.js';
import { archiveSpan, mineCandidates } from '../src/seo/candidates.js';

const target = process.env.SEO_TEST_DATABASE_URL;
const property = process.env.SEO_TEST_PROPERTY ?? 'sc-domain:synthetic.example';
const domain = property.startsWith('sc-domain:')
    ? property.slice('sc-domain:'.length)
    : (URL.canParse(property) ? new URL(property).hostname : property);
const hex = (label: string) => createHash('sha256').update(label, 'utf8').digest('hex');
const ORIGIN_STORE = 'synthetic-self-seed';

// Deterministic self-seed: this suite must be hermetic, so it creates the joint
// date-query-page grain it narrates through the same canonical writer an import
// uses, instead of depending on a hand-populated database.
//
// The scenario is deliberately the smallest one that makes each assertion prove
// something:
//   * 'query one' has TWO pages on 2026-01-01 (1 + 2 clicks), so the 3-click series
//     is a genuine joint sum and `pagesCompeting: 2` is real ownership evidence;
//   * page /one is RESTATED: the same logical observation is imported twice, 5 clicks
//     first and 1 click later. Summing revisions would read 8 clicks, so
//     `clicks: 3` proves the archive resolves revisions rather than adding them;
//   * a second query gives the candidate worklist its two rows — one row per query is
//     the documented contract of mineCandidates, so two candidates require two queries.
interface Observation {
    label: string;
    query: string;
    page: string;
    clicks: number;
    impressions: number;
    position: number;
    capturedAt: string;
    revision: string;
}
const OBSERVATIONS: Observation[] = [
    { label: 'query one /one (superseded revision)', query: 'query one', page: `https://${domain}/one`,
      clicks: 5, impressions: 10, position: 5, capturedAt: '2026-02-01T00:00:00Z', revision: 'initial' },
    { label: 'query one /one (restated revision)', query: 'query one', page: `https://${domain}/one`,
      clicks: 1, impressions: 10, position: 5, capturedAt: '2026-02-02T00:00:00Z', revision: 'restated' },
    { label: 'query one /two', query: 'query one', page: `https://${domain}/two`,
      clicks: 2, impressions: 10, position: 5, capturedAt: '2026-02-01T00:00:00Z', revision: 'initial' },
    { label: 'query two /two', query: 'query two', page: `https://${domain}/two`,
      clicks: 1, impressions: 40, position: 12, capturedAt: '2026-02-01T00:00:00Z', revision: 'initial' }
];

// Explicit opt-in to a disposable fixture database, never an inherited production URL.
describe.skipIf(!target)('central history: real PostgreSQL synthetic rehearsal', () => {
    beforeAll(async () => {
        const url = new URL(target!);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
            || !url.pathname.startsWith('/seo_consolidation_') || url.search) {
            throw new Error('SEO_TEST_DATABASE_URL must name an isolated loopback seo_consolidation_* database');
        }
        vi.stubEnv('SEO_DATABASE_URL', target!);
        // Any accidental old-store read must fail, rather than read another database.
        vi.stubEnv('DATABASE_URL', 'postgres://127.0.0.1:1/retired_store_must_not_be_used');

        // Never mask a dirty fixture: refuse if this property already holds rows.
        const inspector = new pg.Client({ connectionString: target!, connectionTimeoutMillis: 5000 });
        await inspector.connect();
        try {
            const { rows } = await inspector.query(
                'select count(*)::int as n from seo.obs_search_performance_query_page where gsc_property=$1',
                [property]
            );
            if (rows[0].n !== 0) {
                throw new Error(`Refusing to seed: ${rows[0].n} query-page observations already exist for ${property}. ` +
                    'This suite owns a fresh seo_consolidation_* database and never inserts on top of a populated fixture.');
            }
        } finally {
            await inspector.end();
        }

        await centralWrite(async (client) => {
            // Canonical identity, then the observations themselves. SQL stays inline so the
            // fixture is readable next to the assertions it exists to support.
            const org = (await client.query(
                `insert into core.organisations(name) values($1) returning id`,
                ['synthetic central history fixture']
            )).rows[0].id;
            const dom = (await client.query(
                `insert into core.domains(name,organisation_id) values($1,$2) returning id`,
                [domain, org]
            )).rows[0].id;
            const site = (await client.query(
                `insert into seo.site(domain_id,default_archetype,gsc_property) values($1,'national',$2) returning id`,
                [dom, property]
            )).rows[0].id;

            for (const o of OBSERVATIONS) {
                await client.query(
                    `insert into seo.obs_search_performance_query_page
                       (site_id, gsc_property, observed_at, query, page, clicks, impressions, ctr, position,
                        origin, origin_store, source_key, content_fingerprint, captured_at, provenance)
                     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
                    [site, property, '2026-01-01', o.query, o.page, o.clicks, o.impressions,
                        o.clicks / o.impressions, o.position, 'site-measurement', ORIGIN_STORE,
                        hex(`${property}|2026-01-01|${o.query}|${o.page}|${o.capturedAt}`),
                        hex(`${o.query}|${o.page}|${o.clicks}|${o.impressions}|${o.position}`),
                        o.capturedAt, { source: 'synthetic-self-seed', revision: o.revision, label: o.label }]
                );
            }
        });
    });
    afterAll(async () => { await closeCentralWriter(); await closeCentralPool(); vi.unstubAllEnvs(); });

    const history = async (page?: string) => JSON.parse((await rankHistoryHandler({
        siteUrl: property, query: 'query one', page, days: 100_000,
    })).content[0].text);

    it('seeds the archive through the canonical writer and keeps both revisions', async () => {
        // Four retained source rows, three resolved observations: the superseded /one
        // revision is preserved as evidence but must not be read as current.
        const base = await new pg.Client({ connectionString: target!, connectionTimeoutMillis: 5000 });
        await base.connect();
        try {
            const stored = await base.query(
                `select count(*)::int as rows from seo.obs_search_performance_query_page where gsc_property=$1`,
                [property]
            );
            const latest = await base.query(
                `select count(*)::int as rows from seo.obs_search_performance_query_page_latest where gsc_property=$1`,
                [property]
            );
            expect(stored.rows[0].rows).toBe(OBSERVATIONS.length);
            expect(latest.rows[0].rows).toBe(3);
        } finally {
            await base.end();
        }
    });

    it('reads joint query-page observations after repeated imports without summing revisions', async () => {
        const result = await history();
        expect(result.series).toEqual([{ date: '2026-01-01', clicks: 3, impressions: 20, position: 5 }]);
        expect(result.measurement).toMatchObject({ store: 'tts-data', grain: 'date-query-page' });
    });

    it('retains query-to-wrong-page evidence which separate marginals cannot reconstruct', async () => {
        const first = await history('https://synthetic.example/one');
        const second = await history('https://synthetic.example/two');
        expect(first.series).toEqual([{ date: '2026-01-01', clicks: 1, impressions: 10, position: 5 }]);
        expect(second.series).toEqual([{ date: '2026-01-01', clicks: 2, impressions: 10, position: 5 }]);
    });

    it('does not treat a URL-prefix property as an equivalent domain property', async () => {
        const result = JSON.parse((await rankHistoryHandler({ siteUrl: `https://${property.replace(/^sc-domain:/, '')}/`, query: 'query one', days: 100_000 })).content[0].text);
        expect(result.points).toBe(0);
    });

    it('uses the same resolved central history for opportunities and coverage', async () => {
        expect(await archiveSpan(property)).toEqual({
            daysHeld: 1, spanDays: 1, gapDays: 0, from: '2026-01-01', to: '2026-01-01',
        });
        const candidates = await mineCandidates({ siteUrl: property, days: 100_000, minImpressions: 1 });
        expect(candidates).toHaveLength(2);
        expect(candidates.find(row => row.query === 'query one')).toMatchObject({ clicks: 3, impressions: 20, pagesCompeting: 2, position: 5 });
    });
});
