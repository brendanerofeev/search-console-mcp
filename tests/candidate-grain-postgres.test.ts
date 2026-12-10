import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mineCandidates } from '../src/seo/candidates.js';
import { readCentralRankHistory } from '../src/seo/history.js';
import { closeCentralPool } from '../src/store/central.js';

const target = process.env.SEO_DECISIONS_TEST_DATABASE_URL;
describe.skipIf(!target)('candidate source quality: real isolated PostgreSQL', () => {
    let client: pg.Client;
    let siteId: string;
    let property: string;
    beforeAll(async () => {
        const url = new URL(target!);
        if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.startsWith('/seo_consolidation_') || url.search) throw new Error('isolated loopback synthetic database required');
        vi.stubEnv('SEO_DATABASE_URL', target!);
        vi.stubEnv('DATABASE_URL', 'postgres://127.0.0.1:1/retired_store_must_not_be_used');
        client = new pg.Client({ connectionString: target }); await client.connect();
        const domain = `grain-${randomUUID()}.example`; property = `sc-domain:${domain}`;
        const org = await client.query("insert into core.organisations(name) values ('synthetic grain comparison') returning id");
        const d = await client.query('insert into core.domains(organisation_id,name,is_primary) values ($1,$2,true) returning id', [org.rows[0].id, domain]);
        const site = await client.query("insert into seo.site(domain_id,default_archetype,gsc_property) values ($1,'national',$2) returning id", [d.rows[0].id, property]); siteId = site.rows[0].id;
        for (const [page, clicks, position] of [['one', 1, 5], ['two', 3, 15]] as const) {
            const key = createHash('sha256').update(JSON.stringify([property, '2026-01-01', 'sample term', page])).digest('hex');
            await client.query(`insert into seo.obs_search_performance_query_page
                (site_id,gsc_property,observed_at,query,page,clicks,impressions,ctr,position,origin,origin_store,source_key,content_fingerprint,captured_at,provenance)
                values ($1,$2,'2026-01-01','sample term',$3,$4,20,$5,$6,'search-console-mcp','synthetic-grain-test',$7,$7,'2026-01-03T00:00:00Z','{}')`,
                [siteId, property, `https://${domain}/${page}`, clicks, clicks / 20, position, key]);
        }
    });
    afterAll(async () => { await closeCentralPool(); await client?.end(); vi.unstubAllEnvs(); });

    it('retains explicitly labelled joint-history fallback when no query marginal exists', async () => {
        const rows = await mineCandidates({ siteUrl: property, days: 100000, minImpressions: 1 });
        expect(rows[0]).toMatchObject({ clicks: 4, impressions: 40, position: 10, pagesCompeting: 2, metricGrain: 'date-query-page' });
    });

    it('uses successful query marginals for demand metrics, never sums or unions page intersections into them', async () => {
        const keyword = await client.query("insert into seo.keyword(site_id,query) values ($1,'sample term') returning id", [siteId]);
        for (const [status, collectedAt, clicks, impressions, position] of [
            ['ok', '2026-01-04T00:00:00Z', 1, 24, 8],
            ['ok', '2026-01-05T00:00:00Z', 2, 25, 7],
            ['error', '2026-01-06T00:00:00Z', 99, 999, 1],
        ] as const) {
            const run = await client.query(`insert into seo.collection_run(site_id,source,collector,status,outcome,evidence_rows,finished_at)
                values ($1,'search-console','search-console',$2,$2,1,now()) returning id`, [siteId, status]);
            await client.query(`insert into seo.obs_search_performance_query
                (site_id,observed_at,collected_at,source,collection_run_id,keyword_id,query,device,country,clicks,impressions,position)
                values ($1,'2026-01-01',$2,'search-console',$3,$4,'Sample Term','mobile','aus',$5,$6,$7)`,
                [siteId, collectedAt, run.rows[0].id, keyword.rows[0].id, clicks, impressions, position]);
        }
        const rows = await mineCandidates({ siteUrl: property, days: 100000, minImpressions: 1 });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ query: 'sample term', clicks: 2, impressions: 25, position: 7, pagesCompeting: 2, metricGrain: 'date-query-device-country' });
        // Preserving the original joint history is NOT permission to call its sum a query total.
        const history = await readCentralRankHistory({ siteUrl: property, query: 'sample term', days: 100000 });
        expect(history).toMatchObject({ series: [{ clicks: 4, impressions: 40, position: 10 }], measurement: { grain: 'date-query-page' } });
    });
});
