import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { getProfile, listProfiles, upsertProfile, resolveSerpSettings, deleteProfile } from '../src/store/profiles.js';
import { centralQuery, closeCentralPool } from '../src/store/central.js';
import { closeCentralWriter } from '../src/store/central-writer.js';
import { siteProfileHandler } from '../src/tools/fluent/profiles.js';
import { businessProfileHandler } from '../src/tools/fluent/business.js';

const url = process.env.PROFILE_TEST_DATABASE_URL;
// Deliberately dedicated synthetic database: never point this test at customer data.
if (url && !new URL(url).pathname.startsWith('/seo_consolidation_profiles_')) {
    throw new Error('PROFILE_TEST_DATABASE_URL must name a dedicated seo_consolidation_profiles_* database');
}
describe.skipIf(!url)('native profiles against migrated isolated Postgres', () => {
    const client = new pg.Client({ connectionString: url });
    let siteUrl: string;
    let siteId: string;
    let domain: string;
    const oldUrl = process.env.SEO_DATABASE_URL;
    beforeAll(async () => {
        process.env.SEO_DATABASE_URL = url;
        await closeCentralPool();
        await closeCentralWriter();
        await client.connect();
    });
    beforeEach(async () => {
        domain = `profile-${randomUUID()}.example`;
        siteUrl = `sc-domain:${domain}`;
        const org = (await client.query("INSERT INTO core.organisations(name) VALUES('Synthetic profile fixture') RETURNING id")).rows[0].id;
        const did = (await client.query('INSERT INTO core.domains(name,organisation_id) VALUES($1,$2) RETURNING id', [domain, org])).rows[0].id;
        siteId = (await client.query(`INSERT INTO seo.site(domain_id,default_archetype,gsc_property,primary_location,service_areas,brand_terms)
            VALUES($1,'local-service',$2,'Wellington',ARRAY['Wellington'],ARRAY['Fixture']) RETURNING id`, [did, siteUrl])).rows[0].id;
        await client.query(`INSERT INTO seo.business_profile(site_id,summary,services,audiences,goals,exclusions,business_terms,reviewed_at,reviewed_by)
            VALUES($1,'Existing central facts',ARRAY['Maintenance'],ARRAY['Businesses'],'Keep central',ARRAY['jobs'],ARRAY['technician'],'2026-09-21','human-original')`, [siteId]);
        await client.query(`INSERT INTO seo.keyword(site_id,query,is_target) VALUES($1,'approved target',true),($1,'unapproved legacy suggestion',false)`, [siteId]);
        await client.query(`INSERT INTO seo.competitor(site_id,domain,discovered_via) VALUES($1,'rival.example','serp')`, [siteId]);
    });
    afterAll(async () => {
        await client.end();
        await closeCentralPool();
        await closeCentralWriter();
        if (oldUrl === undefined) delete process.env.SEO_DATABASE_URL; else process.env.SEO_DATABASE_URL = oldUrl;
    });
    it('reads canonical identity, business facts, date-only review, targets and competitors without a legacy table', async () => {
        expect((await client.query("SELECT to_regclass('public.site_profile') AS legacy")).rows[0].legacy).toBeNull();
        expect(await getProfile(siteUrl)).toMatchObject({ domain, customer: 'Synthetic profile fixture', description: 'Existing central facts', services: ['Maintenance'], profileReviewedAt: '2026-09-21', trackedQueries: ['approved target'], competitors: ['rival.example'] });
        expect((await listProfiles()).some(p => p.siteUrl === siteUrl)).toBe(true);
    });
    it('preserves omitted fields and central human review while editing operational settings', async () => {
        const p = await upsertProfile({ siteUrl, country: 'nz', language: 'en', device: 'desktop', notes: 'Operational note', ga4PropertyId: 'fixture-123' });
        expect(p).toMatchObject({ description: 'Existing central facts', services: ['Maintenance'], goals: 'Keep central', primaryLocation: 'Wellington', profileReviewedAt: '2026-09-21', country: 'nz', device: 'desktop' });
        expect((await client.query('SELECT reviewed_by FROM seo.business_profile WHERE site_id=$1', [siteId])).rows[0].reviewed_by).toBe('human-original');
        expect((await upsertProfile({ siteUrl, active: null as unknown as boolean })).active).toBe(true);
        expect(await resolveSerpSettings(siteUrl)).toMatchObject({ country: 'nz', language: 'en', device: 'desktop' });
    });
    it('clears only explicit empty arrays and text, leaving canonical target decisions alone', async () => {
        const p = await upsertProfile({ siteUrl, services: [], audiences: [], goals: '', primaryLocation: '', serviceAreas: [], brandTerms: [], competitors: [], profileNotes: '', businessTerms: [], exclusions: [] });
        expect(p).toMatchObject({ services: [], audiences: [], goals: '', primaryLocation: '', serviceAreas: [], brandTerms: [], competitors: [], businessTerms: [], exclusions: [], trackedQueries: ['approved target'] });
        expect((await client.query('SELECT active,discovered_via FROM seo.competitor WHERE site_id=$1', [siteId])).rows[0]).toEqual({ active: false, discovered_via: 'serp' });
    });
    it('round-trips exact timestamp granularity, timezone, and explicit source evidence', async () => {
        const exact = '2026-12-10T09:12:13.123456+10:00';
        const p = await upsertProfile({ siteUrl, profileReviewedAt: exact, profileNotes: 'Reviewed in explicit call' });
        expect(p.profileReviewedAt).toBe(exact);
        expect(p.profileReviewProvenance).toEqual({ source: 'mcp-explicit-profile-edit', reviewedBy: 'mcp-explicit-profile-edit', originalReviewedAt: exact });
        expect((await client.query('SELECT reviewed_at::text FROM seo.business_profile WHERE site_id=$1', [siteId])).rows[0].reviewed_at).toBe('2026-12-10');
        expect((await upsertProfile({ siteUrl, notes: 'No review implied' })).profileReviewedAt).toBe(exact);
    });
    it('uses only existing mapped sites, rejecting unknown and conflicting identity', async () => {
        await expect(upsertProfile({ siteUrl: 'sc-domain:unknown.example', customer: 'Invented' })).rejects.toThrow('Onboard');
        await expect(upsertProfile({ siteUrl, customer: 'Different customer' })).rejects.toThrow('identity changes');
        await expect(upsertProfile({ siteUrl, domain: 'other.example' })).rejects.toThrow('identity changes');
        expect(await getProfile('sc-domain:unknown.example')).toBeUndefined();
    });
    it('does not accept duplicate targets or caller-forged review provenance', async () => {
        await expect(upsertProfile({ siteUrl, trackedQueries: [] })).rejects.toThrow('read-only');
        await expect(upsertProfile({ siteUrl, profileReviewProvenance: { source: 'human' } })).rejects.toThrow('not caller-supplied');
    });
    it('fails closed without explicit market settings, including unknown sites', async () => {
        expect(await getProfile(siteUrl)).toMatchObject({ country: '', language: '', device: undefined });
        await expect(resolveSerpSettings(siteUrl)).rejects.toThrow('Explicit country');
        await expect(resolveSerpSettings('sc-domain:unknown.example')).rejects.toThrow('Explicit country');
        expect(await resolveSerpSettings(siteUrl, { country: 'nz', language: 'en', device: 'desktop' })).toMatchObject({ country: 'nz', device: 'desktop', profileFound: true });
    });
    it('fails closed without central configuration and never consults legacy DATABASE_URL', async () => {
        await closeCentralPool();
        await closeCentralWriter();
        delete process.env.SEO_DATABASE_URL;
        try {
            await expect(getProfile(siteUrl)).rejects.toThrow('SEO_DATABASE_URL');
            await expect(upsertProfile({ siteUrl, notes: 'must not write' })).rejects.toThrow('SEO_DATABASE_URL');
            await expect(resolveSerpSettings(siteUrl, { country: 'nz', language: 'en', device: 'desktop' })).rejects.toThrow('SEO_DATABASE_URL');
        } finally { process.env.SEO_DATABASE_URL = url; }
    });
    it('rolls back partial operational edits on malformed competitor/review input', async () => {
        await expect(upsertProfile({ siteUrl, notes: 'rolled back', competitors: ['https://bad.example'] })).rejects.toThrow('canonical');
        expect((await getProfile(siteUrl))?.notes).toBeUndefined();
        await expect(upsertProfile({ siteUrl, description: 'rolled back', profileReviewedAt: 'yesterday' })).rejects.toThrow('ISO');
        expect((await getProfile(siteUrl))?.description).toBe('Existing central facts');
    });
    it('does not reset manually assigned competitor provenance or metadata', async () => {
        await upsertProfile({ siteUrl, competitors: ['rival.example', 'manual.example'] });
        expect((await client.query('SELECT discovered_via FROM seo.competitor WHERE site_id=$1 AND domain=$2', [siteId, 'rival.example'])).rows[0].discovered_via).toBe('serp');
        expect((await getProfile(siteUrl))?.competitors).toEqual(['manual.example', 'rival.example']);
    });
    it('pauses without deleting site history and refuses destructive shared profile deletion', async () => {
        expect((await upsertProfile({ siteUrl, active: false })).active).toBe(false);
        expect((await listProfiles()).some(p => p.siteUrl === siteUrl)).toBe(false);
        expect((await listProfiles(true)).some(p => p.siteUrl === siteUrl)).toBe(true);
        await expect(deleteProfile(siteUrl)).rejects.toThrow('deletion is disabled');
        expect((await client.query('SELECT count(*) FROM seo.keyword WHERE site_id=$1', [siteId])).rows[0].count).toBe('2');
    });
    it('serves real MCP profile/business set and get handlers against the central store', async () => {
        const set = await siteProfileHandler({ action: 'set', siteUrl, country: 'nz', language: 'en', device: 'desktop', notes: 'MCP operational edit' });
        expect(JSON.parse(set.content[0].text)).toMatchObject({ country: 'nz', notes: 'MCP operational edit' });
        await businessProfileHandler({ action: 'set', siteUrl, description: 'Native business edit', services: [], profileNotes: 'Explicit MCP call' });
        const get = await businessProfileHandler({ action: 'get', siteUrl });
        expect(JSON.parse(get.content[0].text)).toMatchObject({ description: 'Native business edit', services: [], reviewedAt: '2026-09-21', profileNotes: 'Explicit MCP call' });
        expect((await client.query('SELECT summary,services FROM seo.business_profile WHERE site_id=$1', [siteId])).rows[0]).toEqual({ summary: 'Native business edit', services: [] });
    });
    it('later canonical date-only review does not reuse an older precise timestamp or provenance', async () => {
        await upsertProfile({ siteUrl, profileReviewedAt: '2026-09-21T10:11:12.123456+10:00' });
        await client.query("UPDATE seo.business_profile SET reviewed_at='2026-12-10',reviewed_by='native-human' WHERE site_id=$1", [siteId]);
        expect(await getProfile(siteUrl)).toMatchObject({ profileReviewedAt: '2026-12-10', profileReviewProvenance: { source: 'central-business-profile', reviewedBy: 'native-human', precision: 'date' } });
    });
    it('same-day canonical reviewer change invalidates older exact evidence', async () => {
        await upsertProfile({ siteUrl, profileReviewedAt: '2026-09-21T10:11:12.123456+10:00' });
        await client.query("UPDATE seo.business_profile SET reviewed_by='same-day-human' WHERE site_id=$1", [siteId]);
        expect(await getProfile(siteUrl)).toMatchObject({ profileReviewedAt: '2026-09-21', profileReviewProvenance: { source: 'central-business-profile', reviewedBy: 'same-day-human', precision: 'date' } });
    });
    it('serialises concurrent partial edits without erasing the other supplied field', async () => {
        await Promise.all([
            upsertProfile({ siteUrl, notes: 'Concurrent note' }),
            upsertProfile({ siteUrl, services: ['Concurrent service'] }),
        ]);
        expect(await getProfile(siteUrl)).toMatchObject({ notes: 'Concurrent note', services: ['Concurrent service'], goals: 'Keep central' });
    });
    it('works through the intended seo_service role without identity or DDL grants', async () => {
        await closeCentralPool(); await closeCentralWriter();
        const roleUrl = new URL(url!);
        roleUrl.searchParams.set('options', '-c role=seo_service');
        process.env.SEO_DATABASE_URL = roleUrl.toString();
        try {
            expect((await upsertProfile({ siteUrl, country: 'nz', services: ['Service role edit'], competitors: ['service-rival.example'] })).services).toEqual(['Service role edit']);
            expect((await getProfile(siteUrl))?.customer).toBe('Synthetic profile fixture');
        } finally {
            await closeCentralPool(); await closeCentralWriter();
            process.env.SEO_DATABASE_URL = url;
        }
    });
    it('read pool remains read-only even with fixture owner credentials', async () => {
        await expect(centralQuery('UPDATE seo.site SET notes=$2 WHERE id=$1', [siteId, 'forbidden'])).rejects.toThrow('read-only');
    });
});
