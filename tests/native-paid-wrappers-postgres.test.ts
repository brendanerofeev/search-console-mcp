import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {keywordVolumes,enrichCandidates} from '../src/dataforseo/volume.js';
import {keywordVolumeHandler} from '../src/tools/fluent/volume.js';
import {backlinkReportHandler} from '../src/tools/fluent/backlinks.js';
import {backlinkReport,linkGap,linkProspects} from '../src/dataforseo/backlinks.js';
import {getDataForSeoReceipt,getDataForSeoRequest,executeDataForSeoRequest} from '../src/dataforseo/receipts.js';
import {projectProviderFacts,providerMarket,getSiteContext,asSiteContext} from '../src/dataforseo/native-facts.js';
import {closeCentralWriter} from '../src/store/central-writer.js';
import {closeCentralPool} from '../src/store/central.js';
import {fingerprint} from '../src/dataforseo/receipt-format.js';
const target=process.env.NATIVE_PAID_TEST_DATABASE_URL;
const oldTarget=process.env.NATIVE_PAID_OLD_SCHEMA_DATABASE_URL;
if(oldTarget&&(!['127.0.0.1','localhost','[::1]'].includes(new URL(oldTarget).hostname)||!new URL(oldTarget).pathname.startsWith('/seo_consolidation_profiles_')))throw new Error('Old-schema guard test also requires an owned synthetic loopback database');
if(target&&(!['127.0.0.1','localhost','[::1]'].includes(new URL(target).hostname)||!new URL(target).pathname.startsWith('/seo_consolidation_profiles_')))throw new Error('Use dedicated synthetic loopback native-paid database');
const COST='0.000000123456789';
const LOW='0.1234567890123456789001',HIGH='0.0000000000000000000123';
const marketOpts={locationName:'New Zealand',languageName:'English'};
type Fixture={id:string;property:string;domain:string;comp1:string;comp2:string;terms:string[];unmapped:string;store:string};
describe.skipIf(!target)('native paid wrappers against canonical Postgres with synthetic provider transport',()=>{
    const admin=new pg.Client({connectionString:target});
    const old={url:process.env.SEO_DATABASE_URL,login:process.env.DATAFORSEO_LOGIN,password:process.env.DATAFORSEO_PASSWORD};
    let calls:Array<{endpoint:string;task:any}>,badEcho:boolean;
    beforeAll(async()=>{
        await admin.connect();await closeCentralPool();await closeCentralWriter();
        const scoped=new URL(target!);scoped.searchParams.set('options','-c role=seo_service -c default_transaction_read_only=on');
        process.env.SEO_DATABASE_URL=scoped.toString();process.env.DATAFORSEO_LOGIN='synthetic-only';process.env.DATAFORSEO_PASSWORD='synthetic-only';
    });
    afterAll(async()=>{
        vi.unstubAllGlobals();await admin.end();await closeCentralPool();await closeCentralWriter();
        for(const [k,v]of Object.entries({SEO_DATABASE_URL:old.url,DATAFORSEO_LOGIN:old.login,DATAFORSEO_PASSWORD:old.password}))if(v===undefined)delete process.env[k];else process.env[k]=v;
    });
    beforeEach(()=>{
        calls=[];badEcho=false;
        vi.stubGlobal('fetch',vi.fn(async(url:URL|string,init:RequestInit)=>{
            const endpoint=new URL(String(url)).pathname.replace(/^\/v3/,'');const task=JSON.parse(String(init.body))[0];calls.push({endpoint,task});
            let result:any[];
            if(endpoint.includes('/search_volume/'))result=task.keywords.filter((q:string)=>!q.includes('unreturned')).map((keyword:string)=>({
                keyword,location_code:9001,language_code:'en',search_partners:false,
                search_volume:keyword.includes('zero')?0:keyword.includes('unknown')?null:42,competition:'LOW',competition_index:68,
                low_top_of_page_bid:'EXACT_LOW',high_top_of_page_bid:'EXACT_HIGH',monthly_searches:[{year:2026,month:1,search_volume:0},{year:2026,month:2,search_volume:null}],
            }));
            else if(endpoint.includes('/summary/'))result=[{target:badEcho?'wrong-target.example':task.target,backlinks:4_000_000_000,referring_domains:10,referring_main_domains:task.target.startsWith('comp-')?20:5,rank:20,broken_backlinks:null}];
            else if(endpoint.includes('/referring_domains/'))result=[{target:task.target,items_count:task.target.startsWith('comp-')?3:1,items:task.target.startsWith('comp-')?[
                {domain:'shared-own.example',backlinks:1,rank:10,backlinks_spam_score:0},
                {domain:'known-prospect.example',backlinks:task.target.startsWith('comp-one-')?3:null,dofollow_backlinks:null,rank:20,backlinks_spam_score:0,first_seen:'2026-03-01T01:02:03.123456+10:00'},
                {domain:'unknown-spam.example',backlinks:0,rank:null,backlinks_spam_score:null},
            ]:[{domain:'shared-own.example',backlinks:0,rank:null,backlinks_spam_score:0}]}];
            else result=[{items_count:task.limit===5?0:1,total_count:task.limit===5?0:5,items:task.limit===5?null:[{domain_intersection:Object.fromEntries(Object.keys(task.targets).map(k=>[k,{target:'gap-source.example',backlinks:3_000_000_000,rank:Number(k)===1?20:2,backlinks_spam_score:0}]))}]}];
            // Official public examples resolve names to code-only task data.
            // 9001 is a synthetic fixture resolution, not a real location catalogue claim.
            const data={...task};if(endpoint.includes('/search_volume/')){delete data.location_name;delete data.language_name;data.location_code=9001;data.language_code='en';}
            const body=JSON.stringify({status_code:20000,cost:'EXACT_COST',tasks:[{id:`synthetic-task-${calls.length}`,status_code:20000,cost:'EXACT_COST',data,result}]})
                .replace(/"EXACT_COST"/g,COST).replace(/"EXACT_LOW"/g,LOW).replace(/"EXACT_HIGH"/g,HIGH);
            return new Response(body,{status:200});
        }));
    });
    async function addQuery(f:Fixture,query:string,register:boolean){
        if(register)await admin.query('INSERT INTO seo.keyword(site_id,query,is_target) VALUES($1,$2,false)',[f.id,query]);
        await admin.query(`INSERT INTO seo.obs_search_performance_query_page(site_id,gsc_property,observed_at,query,page,clicks,impressions,ctr,position,origin,origin_store,source_key,content_fingerprint,captured_at,provenance)
            VALUES($1,$2,CURRENT_DATE,$3,$4,1,100,0.01,5,'search-console-mcp',$5,$6,$7,now(),'{}')`,[f.id,f.property,query,`https://${f.domain}/fixture`,f.store,fingerprint({query}),fingerprint({query,metrics:'synthetic'})]);
    }
    async function fixture(register=true):Promise<Fixture>{
        const uid=randomUUID(),store=`paid-fixture-${uid}`,domain=`paid-${uid}.example`;
        const org=(await admin.query('INSERT INTO core.organisations(name) VALUES($1) RETURNING id',[store])).rows[0].id;
        const did=(await admin.query('INSERT INTO core.domains(name,organisation_id) VALUES($1,$2) RETURNING id',[domain,org])).rows[0].id;
        const property=`sc-domain:${domain}`;
        const id=(await admin.query("INSERT INTO seo.site(domain_id,gsc_property,default_archetype,country,language,device,primary_location) VALUES($1,$2,'national','au','en','mobile','Human business geography only') RETURNING id",[did,property])).rows[0].id;
        await admin.query("INSERT INTO seo.business_profile(site_id,summary) VALUES($1,'Synthetic native business')",[id]);
        const comp1=`comp-one-${uid}.example`,comp2=`comp-two-${uid}.example`;
        for(const c of [comp1,comp2])await admin.query("INSERT INTO seo.competitor(site_id,domain,discovered_via) VALUES($1,$2,'manual')",[id,c]);
        const terms=['demand','zero','unknown','unreturned'].map(p=>`${p} fixture ${uid}`),unmapped=`unmapped fixture ${uid}`;
        const f={id,property,domain,comp1,comp2,terms,unmapped,store};
        for(const q of terms)await addQuery(f,q,register);await addQuery(f,unmapped,false);return f;
    }
    it('retains arbitrary research in a private global receipt without inventing site or dimensions',async()=>{
        const op=randomUUID();const term=`arbitrary research ${randomUUID()}`;
        const result=await keywordVolumes([term],{...marketOpts,operationId:op});
        expect(result.volumes[0]).toMatchObject({keyword:term,searchVolume:42,lowBidUsd:LOW,highBidUsd:HIGH});
        expect(result.costUsdExact).toBe(COST);expect(calls).toHaveLength(1);
        expect((await admin.query('SELECT site_id FROM seo_private.provider_request WHERE operation_id=$1',[op])).rows[0].site_id).toBeNull();
        expect((await admin.query('SELECT count(*) FROM seo.keyword WHERE query=$1',[term])).rows[0].count).toBe('0');
        await expect(projectProviderFacts(op)).rejects.toThrow('global research');
    });
    it('returns actual fluent tool JSON with unknown-safe totals and persisted native report facts',async()=>{
        const suffix=randomUUID(),volumeOp=randomUUID();
        const out=JSON.parse((await keywordVolumeHandler({...marketOpts,operationId:volumeOp,keywords:[`unknown fixture ${suffix}`,`unreturned fixture ${suffix}`]})).content[0].text);
        expect(out.summary).toMatchObject({totalMonthlyVolume:null,knownMonthlyVolumeSubtotal:0,noData:1,notReturned:1});
        expect(out).toMatchObject({operationId:volumeOp,requestedMarket:{location_name:'New Zealand',language_name:'English'},resolvedMarket:{location_code:9001,language_code:'en'}});
        const f=await fixture(),root=randomUUID();
        const report=JSON.parse((await backlinkReportHandler({siteUrl:f.property,operationId:root})).content[0].text);
        expect(report).toMatchObject({operationId:root,status:'succeeded',site:{target:f.domain},costUsdExact:'0.000000370370367'});
        expect((await admin.query('SELECT count(*) FROM seo.obs_backlink_summary WHERE site_id=$1',[f.id])).rows[0].count).toBe('3');
    });
    it('enriches only mapped current terms, preserves exact market/bids/nulls and replays before eligibility can change',async()=>{
        const f=await fixture();const op=randomUUID();
        const result=await enrichCandidates(f.property,{...marketOpts,operationId:op});
        expect(result.enriched).toBe(3);expect(result.withVolume).toBe(1);expect(result.zeroVolume).toEqual([f.terms[1]]);
        expect(result.unmappedTerms).toEqual([f.unmapped]);expect(result.notReturned).toEqual([f.terms[3]]);
        expect(calls).toHaveLength(1);expect(calls[0].task.keywords).not.toContain(f.unmapped);
        const facts=(await admin.query(`SELECT m.search_volume::text,m.low_bid_usd::text,m.high_bid_usd::text,m.competition_label,m.competition_index_raw,m.market_requested,m.market_resolved,m.seasonality,m.monthly_searches,m.collected_at=e.recorded_at AS exact_capture
            FROM seo.obs_keyword_metrics m JOIN seo_private.provider_request_event e ON e.operation_id=m.provider_operation_id AND e.phase='response' WHERE m.provider_operation_id=$1 ORDER BY m.search_volume NULLS LAST`,[op])).rows;
        expect(facts).toHaveLength(3);expect(facts.map(r=>r.search_volume)).toEqual(['0','42',null]);
        for(const row of facts){expect(row).toMatchObject({low_bid_usd:LOW,high_bid_usd:HIGH,competition_label:'LOW',competition_index_raw:68,market_requested:{location_name:'New Zealand',language_name:'English'},market_resolved:{location_code:9001,language_code:'en'},seasonality:null,exact_capture:true});expect(row.monthly_searches[1].volume).toBeNull();}
        expect((await admin.query('SELECT count(*) FROM seo.obs_keyword_metrics_latest WHERE provider_operation_id=$1',[op])).rows[0].count).toBe('0');
        expect((await admin.query('SELECT count(*) FROM seo.obs_keyword_metrics_by_market_latest WHERE provider_operation_id=$1',[op])).rows[0].count).toBe('3');
        const run=(await admin.query('SELECT collector,cost_cents,cost_usd::text,evidence_rows FROM seo.collection_run WHERE provider_operation_id=$1',[op])).rows[0];
        expect(run).toEqual({collector:null,cost_cents:null,cost_usd:COST,evidence_rows:4});
        await addQuery(f,`new mapped candidate ${randomUUID()}`,true);
        expect((await enrichCandidates(f.property,{...marketOpts,operationId:op})).requestedTerms).toEqual(result.requestedTerms);
        expect(calls).toHaveLength(1);
        await expect(enrichCandidates(f.property,{...marketOpts,locationName:'Australia',operationId:op})).rejects.toThrow('already bound');expect(calls).toHaveLength(1);
        expect((await admin.query('SELECT country FROM seo.site WHERE id=$1',[f.id])).rows[0].country).toBe('au');
    });
    it('projects the official public code-only response shape without inventing name/ISO mappings',async()=>{
        const publicFixture=JSON.parse(readFileSync(new URL('./fixtures/dataforseo-volume-public-example.json',import.meta.url),'utf8'));
        const f=await fixture(),op=randomUUID();
        const response=structuredClone(publicFixture.response);
        response.tasks[0].data.keywords=[f.terms[0]];response.tasks[0].result[0].keyword=f.terms[0];
        vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(response),{status:200})));
        const result=await enrichCandidates(f.property,{operationId:op,locationName:publicFixture.requestNames.location_name,languageName:publicFixture.requestNames.language_name});
        expect(result.volumes[0]).toMatchObject({cpcUsd:'7.95',lowBidUsd:'1.69',highBidUsd:'10.04'});
        const row=(await admin.query('SELECT cpc_cents,market_requested,market_resolved FROM seo.obs_keyword_metrics WHERE provider_operation_id=$1',[op])).rows[0];
        expect(row).toEqual({cpc_cents:795,market_requested:{location_name:'United States',language_name:'English'},market_resolved:{location_code:2840,language_code:'en'}});
        expect((await getDataForSeoReceipt(op))?.receipt.costEvidence?.issue).toContain('different costs');
    });
    it('binds a no-work intent with NULL task/response/cost and replays it after new mapped terms appear',async()=>{
        const f=await fixture(false),op=randomUUID();
        const first=await enrichCandidates(f.property,{...marketOpts,operationId:op});
        expect(first).toMatchObject({status:'not-dispatched',costUsdExact:null,enriched:0});expect(calls).toHaveLength(0);
        await admin.query('INSERT INTO seo.keyword(site_id,query) VALUES($1,$2)',[f.id,f.terms[0]]);
        expect((await enrichCandidates(f.property,{...marketOpts,operationId:op})).replayed).toBe(true);expect(calls).toHaveLength(0);
        const row=(await admin.query(`SELECT r.request_body,e.response_body,e.cost_usd,e.receipt FROM seo_private.provider_request r JOIN seo_private.provider_request_event e ON e.operation_id=r.operation_id WHERE r.operation_id=$1`,[op])).rows[0];
        expect(row).toMatchObject({request_body:null,response_body:null,cost_usd:null,receipt:{status:'not-dispatched',chargeState:'not-dispatched',reason:'no-eligible-mapped-terms'}});
        expect((await getDataForSeoRequest(op))?.task).toBeNull();expect((await getDataForSeoReceipt(op))?.receipt.providerTaskId).toBeNull();
    });
    it('projects complete report targets, rejects child-as-root reuse and ignores later implicit profile competitors on replay',async()=>{
        const f=await fixture(),root=randomUUID();
        const result=await backlinkReport(f.property,[],{operationId:root});
        expect(calls).toHaveLength(3);expect(result.site.target).toBe(f.domain);expect(result.site.backlinks).toBe(4_000_000_000);expect(result.site.brokenBacklinks).toBeNull();
        expect(result.costUsdExact).toBe('0.000000370370367');expect(result.childOperationIds).toHaveLength(2);
        const rows=(await admin.query('SELECT operation_id,request_context FROM seo_private.provider_request WHERE operation_id=ANY($1::uuid[])',[[root,...result.childOperationIds]])).rows;
        for(const row of rows)expect(row.request_context.manifest).toMatchObject({rootOperationId:root,eligibility:{targets:[f.comp1,f.comp2,f.domain].sort()}});
        expect((await admin.query('SELECT count(*) FROM seo.obs_backlink_summary WHERE site_id=$1',[f.id])).rows[0].count).toBe('3');
        await expect(backlinkReport(f.property,[],{operationId:result.childOperationIds[0]})).rejects.toThrow('already bound');expect(calls).toHaveLength(3);
        await admin.query("INSERT INTO seo.competitor(site_id,domain,discovered_via) VALUES($1,'new-profile-comp.example','manual')",[f.id]);
        expect((await backlinkReport(f.property,[],{operationId:root})).competitors).toHaveLength(2);expect(calls).toHaveLength(3);
        await expect(backlinkReport(f.property,['different-user-comp.example'],{operationId:root})).rejects.toThrow('already bound');expect(calls).toHaveLength(3);
    });
    it('keeps competitor referral feeds out of own-site latest and preserves source timestamps/unknown counts',async()=>{
        const f=await fixture(),root=randomUUID();
        const result=await linkProspects(f.property,[],{operationId:root});expect(calls).toHaveLength(3);
        expect(result.prospects).toHaveLength(1);expect(result.prospects[0]).toMatchObject({domain:'known-prospect.example',backlinks:null,dofollowBacklinks:null,competitorsLinked:2,spamScore:0});
        expect(result.unknownSpamDomains).toEqual(['unknown-spam.example']);
        const own=(await admin.query('SELECT referring_domain,target_domain FROM seo.obs_referring_domain_latest WHERE site_id=$1',[f.id])).rows;
        expect(own).toEqual([{referring_domain:'shared-own.example',target_domain:f.domain}]);
        const peers=(await admin.query("SELECT target_domain,first_seen_original,first_seen::text FROM seo.obs_referring_domain_by_target_latest WHERE site_id=$1 AND referring_domain='known-prospect.example' ORDER BY target_domain",[f.id])).rows;
        expect(peers).toHaveLength(2);for(const r of peers){expect([f.comp1,f.comp2]).toContain(r.target_domain);expect(r.first_seen_original).toBe('2026-03-01T01:02:03.123456+10:00');expect(r.first_seen).toBe('2026-03-01');}
        await expect(linkProspects(f.property,[],{operationId:root,limit:99})).rejects.toThrow('already bound');expect(calls).toHaveLength(3);
    });
    it('certifies native intersection through the validating definer while keeping ad-hoc scopes out of old readers',async()=>{
        const f=await fixture(),root=randomUUID();
        const oldRun=(await admin.query("INSERT INTO seo.collection_run(site_id,source,status) VALUES($1,'dataforseo','ok') RETURNING id",[f.id])).rows[0].id;
        const raw=(await admin.query("INSERT INTO seo.raw_response(collection_run_id,endpoint,request,response,retain_until) VALUES($1,'synthetic-scheduled','{}','{}','infinity') RETURNING id",[oldRun])).rows[0].id;
        await admin.query("INSERT INTO seo.obs_domain_intersection_snapshot(site_id,observed_at,collected_at,source,collection_run_id,raw_response_id,competitor_domains,excluded_domains,gap_count) VALUES($1,CURRENT_DATE,'2026-01-01','dataforseo',$2,$3,ARRAY['scheduled-comp.example'],$4,1)",[f.id,oldRun,raw,[f.domain]]);
        await admin.query("INSERT INTO seo.obs_domain_intersection(site_id,observed_at,collected_at,source,collection_run_id,referring_domain,backlinks) VALUES($1,CURRENT_DATE,'2026-01-01','dataforseo',$2,'scheduled-gap.example',3)",[f.id,oldRun]);
        const result=await linkGap(f.property,[],40,{operationId:root});expect(result.total).toBe(5);expect(result.domains[0]).toMatchObject({domain:'gap-source.example',backlinks:6_000_000_000,competitorsLinked:2,rank:2,spamScore:0});
        const header=(await admin.query('SELECT gap_count,total_count::text,request_limit,raw_response_id FROM seo.obs_domain_intersection_snapshot WHERE provider_operation_id=$1',[root])).rows[0];
        expect(header).toEqual({gap_count:1,total_count:'5',request_limit:40,raw_response_id:null});
        expect((await admin.query('SELECT referring_domain FROM seo.obs_domain_intersection_latest WHERE site_id=$1',[f.id])).rows).toEqual([{referring_domain:'scheduled-gap.example'}]);
        expect((await admin.query('SELECT referring_domain,backlinks::text,competitors_linked FROM seo.obs_domain_intersection_by_scope_latest WHERE site_id=$1',[f.id])).rows).toEqual([{referring_domain:'gap-source.example',backlinks:'6000000000',competitors_linked:2}]);
        expect((await admin.query("SELECT has_table_privilege('seo_service','seo.obs_domain_intersection_snapshot','INSERT') ok")).rows[0].ok).toBe(false);
        expect((await admin.query('SELECT count(*) FROM seo.raw_response WHERE collection_run_id=(SELECT id FROM seo.collection_run WHERE provider_operation_id=$1)',[root])).rows[0].count).toBe('0');
        const empty=await linkGap(f.property,[f.comp1],5,{operationId:randomUUID()});expect(empty.domains).toEqual([]);expect(empty.total).toBe(0);
        expect((await admin.query('SELECT referring_domain FROM seo.obs_domain_intersection_latest WHERE site_id=$1',[f.id])).rows).toEqual([{referring_domain:'scheduled-gap.example'}]);
        expect(calls).toHaveLength(2);
    });
    it('binds empty comparison no-ops and never invents measured zero totals or later charges',async()=>{
        const f=await fixture();await admin.query('UPDATE seo.competitor SET active=false WHERE site_id=$1',[f.id]);
        const root=randomUUID(),prospectRoot=randomUUID();
        const gap=await linkGap(f.property,[],40,{operationId:root});
        expect(gap).toMatchObject({total:null,status:'not-dispatched',chargeState:'not-dispatched',costUsdExact:null});
        const prospects=await linkProspects(f.property,[],{operationId:prospectRoot});
        expect(prospects).toMatchObject({ourDomains:null,totalCandidates:null,status:'not-dispatched',costUsdExact:null});
        await admin.query('UPDATE seo.competitor SET active=true WHERE site_id=$1',[f.id]);
        expect((await linkGap(f.property,[],40,{operationId:root})).status).toBe('not-dispatched');
        expect((await linkProspects(f.property,[],{operationId:prospectRoot})).status).toBe('not-dispatched');expect(calls).toHaveLength(0);
    });
    it('serialises simultaneous first native projections without duplicating facts or collection runs',async()=>{
        const f=await fixture(),op=randomUUID(),owner=await getSiteContext(f.property);
        const kid=(await admin.query('SELECT id FROM seo.keyword WHERE site_id=$1 AND query=$2',[f.id,f.terms[0]])).rows[0].id;
        const task={keywords:[f.terms[0]],location_name:'New Zealand',language_name:'English',search_partners:false};
        await executeDataForSeoRequest({operationId:op,endpoint:'/keywords_data/google_ads/search_volume/live',task,context:asSiteContext(owner,{market:providerMarket('New Zealand','English'),keywordIds:{[f.terms[0]]:kid}})},
            {transport:async()=>({httpStatus:200,body:new TextEncoder().encode(JSON.stringify({status_code:20000,cost:0,tasks:[{status_code:20000,data:{location_code:9001,language_code:'en'},result:[{keyword:f.terms[0],location_code:9001,language_code:'en',search_volume:0}]}]}))})});
        const projections=await Promise.all([projectProviderFacts(op),projectProviderFacts(op)]);
        expect(projections.filter(p=>p.replayed)).toHaveLength(1);
        expect((await admin.query('SELECT count(*) FROM seo.collection_run WHERE provider_operation_id=$1',[op])).rows[0].count).toBe('1');
        expect((await admin.query('SELECT count(*) FROM seo.obs_keyword_metrics WHERE provider_operation_id=$1',[op])).rows[0].count).toBe('1');
    });
    it.skipIf(!oldTarget)('refuses an owned old schema before dispatch rather than taking payment then discovering missing columns',async()=>{
        const legacy=new pg.Client({connectionString:oldTarget});await legacy.connect();
        const previous=process.env.SEO_DATABASE_URL,op=randomUUID(),domain=`old-schema-${randomUUID()}.example`,property=`sc-domain:${domain}`;
        try{
            expect((await legacy.query("SELECT to_regclass('seo.provider_fact_projection') relation")).rows[0].relation).toBeNull();
            const org=(await legacy.query("INSERT INTO core.organisations(name) VALUES('Synthetic old schema guard') RETURNING id")).rows[0].id;
            const did=(await legacy.query('INSERT INTO core.domains(name,organisation_id) VALUES($1,$2) RETURNING id',[domain,org])).rows[0].id;
            await legacy.query("INSERT INTO seo.site(domain_id,gsc_property,default_archetype) VALUES($1,$2,'national')",[did,property]);
            await closeCentralPool();await closeCentralWriter();process.env.SEO_DATABASE_URL=oldTarget;
            await expect(backlinkReport(property,[],{operationId:op})).rejects.toThrow();
            expect(calls).toHaveLength(0);
            expect((await legacy.query('SELECT count(*) FROM seo_private.provider_request WHERE operation_id=$1',[op])).rows[0].count).toBe('0');
        }finally{await closeCentralPool();await closeCentralWriter();process.env.SEO_DATABASE_URL=previous;await legacy.end();}
    });
    it('rejects conflicting target echoes after retaining a paid receipt and dispatches no later children',async()=>{
        const f=await fixture(),root=randomUUID();badEcho=true;
        await expect(backlinkReport(f.property,[],{operationId:root})).rejects.toThrow('conflicting');expect(calls).toHaveLength(1);
        expect((await getDataForSeoReceipt(root))?.receipt.status).toBe('succeeded');
        expect((await admin.query('SELECT count(*) FROM seo.obs_backlink_summary WHERE site_id=$1',[f.id])).rows[0].count).toBe('0');
    });
    it('rejects explicit requested/returned market-code mismatches and retains the charged receipt',async()=>{
        const f=await fixture(),op=randomUUID(),owner=await getSiteContext(f.property);
        const task={keywords:[f.terms[0]],location_code:9002,language_code:'en',search_partners:false};
        await executeDataForSeoRequest({operationId:op,endpoint:'/keywords_data/google_ads/search_volume/live',task,context:asSiteContext(owner,{market:{location_code:9002,language_code:'en'},keywordIds:{[f.terms[0]]:(await admin.query('SELECT id FROM seo.keyword WHERE site_id=$1 AND query=$2',[f.id,f.terms[0]])).rows[0].id}})},
            {transport:async()=>({httpStatus:200,body:new TextEncoder().encode(JSON.stringify({status_code:20000,cost:0,tasks:[{status_code:20000,data:task,result:[{keyword:f.terms[0],location_code:9001,language_code:'en',search_volume:0}]}]}))})});
        await expect(projectProviderFacts(op)).rejects.toThrow('differs');expect((await getDataForSeoReceipt(op))?.receipt.costUsdExact).toBe('0');
        expect((await admin.query('SELECT count(*) FROM seo.obs_keyword_metrics WHERE provider_operation_id=$1',[op])).rows[0].count).toBe('0');
    });
});
