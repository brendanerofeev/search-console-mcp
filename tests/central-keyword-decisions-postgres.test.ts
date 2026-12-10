import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { keywordDecideHandler } from '../src/tools/fluent/report.js';
import { getProfile } from '../src/store/profiles.js';
import { closeCentralPool } from '../src/store/central.js';
import { closeCentralWriter } from '../src/store/central-writer.js';
import { listCentralTargets } from '../src/seo/targets.js';

const target = process.env.SEO_DECISIONS_TEST_DATABASE_URL;
describe.skipIf(!target)('canonical decisions: real synthetic PostgreSQL journey', () => {
    let client: pg.Client;
    let siteId: string;
    let property: string;
    let domain: string;
    const decide = async (options: Record<string, unknown>) => JSON.parse((await keywordDecideHandler({
        siteUrl: property, keywords: ['service one'], decision: 'targeted', ...options,
    } as Parameters<typeof keywordDecideHandler>[0])).content[0].text);

    beforeAll(async () => {
        const url = new URL(target!);
        if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.startsWith('/seo_consolidation_') || url.search) throw new Error('isolated loopback synthetic database required');
        vi.stubEnv('SEO_DATABASE_URL', target!);
        vi.stubEnv('DATABASE_URL', 'postgres://127.0.0.1:1/retired_store_must_not_be_used');
        client = new pg.Client({ connectionString: target }); await client.connect();
        domain = `decisions-${randomUUID()}.example`; property = `sc-domain:${domain}`;
        const org = await client.query("insert into core.organisations(name) values ('synthetic keyword decision journey') returning id");
        const d = await client.query('insert into core.domains(organisation_id,name,is_primary) values ($1,$2,true) returning id', [org.rows[0].id, domain]);
        const site = await client.query("insert into seo.site(domain_id,default_archetype,gsc_property) values ($1,'national',$2) returning id", [d.rows[0].id, property]); siteId = site.rows[0].id;
    });
    afterAll(async () => { await closeCentralPool(); await closeCentralWriter(); await client?.end(); vi.unstubAllEnvs(); });

    it('updates one canonical list and profile tracking with atomic decision provenance', async () => {
        const result = await decide({ keywords: [' Service One ', 'service two'], targetPosition: 15,
            targetPage: `https://${domain}/service`, notes: 'synthetic approved scope', decisionSource: 'synthetic test decision reference' });
        expect(result).toMatchObject({ activeTargets: 2, store: 'tts-data' });
        expect((await getProfile(property))?.trackedQueries).toEqual(['service one', 'service two']);
        const targets = await listCentralTargets(property);
        expect(targets.count).toBe(2);
        expect(targets.targets.every(row => row.goalPosition === 15 && row.ownerSource === 'manual')).toBe(true);
        expect(targets.market).toMatchObject({ country: null, device: null, language: null });
        const events = await client.query('select decision,applied_to_current,goal_position,provenance from seo.keyword_decision_event where site_id=$1', [siteId]);
        expect(events.rows).toHaveLength(2);
        expect(events.rows.every(row => row.decision === 'targeted' && row.applied_to_current && row.goal_position === 15)).toBe(true);
        expect(events.rows[0].provenance.decisionSource).toBe('synthetic test decision reference');
    });

    it('preserves an existing manual owner, goal and assignment timestamp on omitted fields', async () => {
        await client.query("update seo.keyword set target_page_assigned_at='2026-01-02T03:04:05.123456Z' where site_id=$1 and query='service one'", [siteId]);
        const before = (await client.query("select target_page_id,target_page_assigned_at::text as target_page_assigned_at from seo.keyword where site_id=$1 and query='service one'", [siteId])).rows[0];
        await decide({ notes: 'updated synthetic note' });
        const after = (await client.query("select target_page_id,target_page_assigned_at::text as target_page_assigned_at,goal_position from seo.keyword where site_id=$1 and query='service one'", [siteId])).rows[0];
        expect(after.target_page_id).toBe(before.target_page_id);
        expect(after.target_page_assigned_at).toEqual(before.target_page_assigned_at);
        expect(after.goal_position).toBe(15);
        const event = (await client.query(`select previous_state->>'target_page_assigned_at' as before_time,
            resulting_state->>'target_page_assigned_at' as after_time
            from seo.keyword_decision_event e join seo.keyword k on k.id=e.keyword_id
            where e.site_id=$1 and k.query='service one' order by e.recorded_at desc limit 1`, [siteId])).rows[0];
        expect(event.before_time).toBe(before.target_page_assigned_at);
        expect(event.after_time).toBe(before.target_page_assigned_at);
    });

    it('rolls back a whole mixed batch rather than inventing a goal or leaving orphan events', async () => {
        const countBefore = (await client.query('select count(*)::int as count from seo.keyword_decision_event where site_id=$1', [siteId])).rows[0].count;
        await expect(decide({ keywords: ['service one', 'brand new target'], notes: 'must roll back' })).rejects.toThrow('explicit goal');
        expect((await client.query("select count(*)::int as count from seo.keyword where site_id=$1 and query='brand new target'", [siteId])).rows[0].count).toBe(0);
        expect((await client.query("select target_notes from seo.keyword where site_id=$1 and query='service one'", [siteId])).rows[0].target_notes).toBe('updated synthetic note');
        expect((await client.query('select count(*)::int as count from seo.keyword_decision_event where site_id=$1', [siteId])).rows[0].count).toBe(countBefore);
    });

    it('removes tracking on rejection without deleting the keyword or its decision history', async () => {
        const result = await decide({ keywords: ['service two'], decision: 'rejected', notes: 'synthetic rejection' });
        expect(result.activeTargets).toBe(1);
        expect((await getProfile(property))?.trackedQueries).toEqual(['service one']);
        expect((await client.query("select is_target from seo.keyword where site_id=$1 and query='service two'", [siteId])).rows[0].is_target).toBe(false);
        expect((await client.query("select count(*)::int as count from seo.keyword_decision_event e join seo.keyword k on k.id=e.keyword_id where e.site_id=$1 and k.query='service two'", [siteId])).rows[0].count).toBe(2);
    });

    it('does not collapse a URL-prefix property into a domain or create guessed mappings', async () => {
        await expect(decide({ siteUrl: `https://${domain}/`, keywords: ['wrong scope'], targetPosition: 5 })).rejects.toThrow('mapping');
        expect((await client.query("select count(*)::int as count from seo.keyword where site_id=$1 and query='wrong scope'", [siteId])).rows[0].count).toBe(0);
    });
});
