import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decideCentralMonitoring } from '../src/seo/monitoring.js';
import { getProfile } from '../src/store/profiles.js';
import { closeCentralPool } from '../src/store/central.js';
import { closeCentralWriter } from '../src/store/central-writer.js';
const target = process.env.SEO_MONITOR_TEST_DATABASE_URL;
describe.skipIf(!target)('brand monitoring: real canonical PostgreSQL, not SEO goal activation', () => {
    let client: pg.Client, siteId: string, property: string;
    const originalId = randomUUID();
    const source = 'synthetic local acceptance, not an actual historical approval';
    const command = (keywords: string[], decision: 'monitor'|'stop' = 'monitor', operationId = randomUUID()) => ({ operationId, siteUrl: property, keywords, decision, decisionSource: source });
    beforeAll(async () => {
        const url = new URL(target!); if(!['127.0.0.1','localhost'].includes(url.hostname)||!url.pathname.startsWith('/seo_consolidation_')||url.search)throw Error('isolated synthetic target required');
        vi.stubEnv('SEO_DATABASE_URL',target!); vi.stubEnv('DATABASE_URL','postgres://127.0.0.1:1/retired');
        client = new pg.Client({connectionString:target}); await client.connect();
        const domain = `monitor-${randomUUID()}.example`; property=`sc-domain:${domain}`;
        const org=await client.query("insert into core.organisations(name) values ('synthetic brand monitoring') returning id");
        const d=await client.query('insert into core.domains(organisation_id,name,is_primary) values($1,$2,true) returning id',[org.rows[0].id,domain]);
        siteId=(await client.query("insert into seo.site(domain_id,gsc_property,measurement_mode,default_archetype,brand_terms) values($1,$2,'brand-monitoring',null,ARRAY['Synthetic']) returning id",[d.rows[0].id,property])).rows[0].id;
    });
    afterAll(async()=>{await closeCentralPool();await closeCentralWriter();await client?.end();vi.unstubAllEnvs();});
    it('exposes explicit monitoring scope with no invented classification or target list',async()=>{
        expect(await getProfile(property)).toMatchObject({measurementMode:'brand-monitoring',trackedQueries:[],monitoredQueries:[]});
        expect((await client.query('select default_archetype from seo.site where id=$1',[siteId])).rows[0].default_archetype).toBeNull();
    });
    it('records brand visibility, source and exact snapshots without making SEO targets or goals',async()=>{
        expect(await decideCentralMonitoring(command(['Synthetic One','synthetic two'],'monitor',originalId))).toMatchObject({replayed:false,currentMonitoredQueries:['synthetic one','synthetic two']});
        expect((await client.query('select is_target,goal_position,is_monitored from seo.keyword where site_id=$1 order by query',[siteId])).rows).toEqual([
            {is_target:false,goal_position:null,is_monitored:true},{is_target:false,goal_position:null,is_monitored:true}]);
        expect((await client.query('select decision,original_decided_at,provenance from seo.keyword_decision_event where site_id=$1',[siteId])).rows).toEqual(expect.arrayContaining([expect.objectContaining({decision:'monitored',original_decided_at:null,provenance:expect.objectContaining({decisionSource:source})})]));
        expect(await getProfile(property)).toMatchObject({trackedQueries:[],monitoredQueries:['synthetic one','synthetic two']});
    });
    it('replays the original command without reversing a newer explicit stop',async()=>{
        await decideCentralMonitoring(command(['synthetic one'],'stop'));
        const count=(await client.query('select count(*) from seo.keyword_decision_event where site_id=$1',[siteId])).rows[0].count;
        expect(await decideCentralMonitoring(command(['synthetic two','SYNTHETIC ONE'],'monitor',originalId))).toMatchObject({replayed:true,currentMonitoredQueries:['synthetic two']});
        expect((await client.query('select count(*) from seo.keyword_decision_event where site_id=$1',[siteId])).rows[0].count).toBe(count);
        await expect(decideCentralMonitoring({...command(['synthetic one'],'monitor',originalId),notes:'changed intent'})).rejects.toThrow('bound to another');
    });
    it('durably replays an absent-dimension stop without disabling a later new monitor',async()=>{
        const noop=command(['synthetic later'],'stop');
        expect(await decideCentralMonitoring(noop)).toMatchObject({recordedResult:[{query:'synthetic later',applied:false,monitored:false}]});
        expect((await client.query("select count(*) from seo.keyword where site_id=$1 and query='synthetic later'",[siteId])).rows[0].count).toBe('0');
        await decideCentralMonitoring(command(['synthetic later']));
        expect(await decideCentralMonitoring(noop)).toMatchObject({replayed:true,currentMonitoredQueries:['synthetic later','synthetic two']});
    });
    it('fails the whole batch on unsupported brand evidence or ambiguous canonical dimension',async()=>{
        await expect(decideCentralMonitoring(command(['synthetic new','unrelated service']))).rejects.toThrow('configured brand evidence');
        expect((await client.query("select count(*) from seo.keyword where site_id=$1 and query='synthetic new'",[siteId])).rows[0].count).toBe('0');
        await client.query("insert into seo.keyword(site_id,query) values($1,'Synthetic Alias'),($1,'synthetic alias')",[siteId]);
        await expect(decideCentralMonitoring(command(['synthetic alias']))).rejects.toThrow('Ambiguous canonical keyword');
    });
    it('does not modify retained manual owner/goal timestamps while toggling visibility',async()=>{
        await client.query("update seo.keyword set goal_position=9,priority=2,target_notes='retained manual evidence',target_page_assigned_at='2026-01-02T03:04:05.123456Z' where site_id=$1 and query='synthetic two'",[siteId]);
        await decideCentralMonitoring(command(['synthetic two'],'stop'));
        const held=await client.query("select goal_position,priority,target_notes,to_char(target_page_assigned_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as assigned from seo.keyword where site_id=$1 and query='synthetic two'",[siteId]);
        expect(held.rows[0]).toEqual({goal_position:9,priority:2,target_notes:'retained manual evidence',assigned:'2026-01-02T03:04:05.123456Z'});
        const event=await client.query("select resulting_state->>'target_page_assigned_at' as assigned from seo.keyword_decision_event where site_id=$1 and decision='unmonitored' order by recorded_at desc limit 1",[siteId]);
        expect(event.rows[0].assigned).toBe('2026-01-02T03:04:05.123456+00:00');
    });
});
