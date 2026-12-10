import type pg from 'pg';
import { centralQuery } from '../store/central.js';
import { centralWrite } from '../store/central-writer.js';
import { fingerprint,assertJson,type Json } from './receipt-format.js';
import type { ProviderContext } from './receipts.js';
import { parseKeywordVolumes,parseBacklinkSummary,parseReferringDomains,parseDomainIntersection } from './typed-facts.js';

export type SiteOwner={siteId:string;siteUrl:string;domainId:number;organisationId:number;domain:string};
export type ProjectionKind='keyword-volume'|'backlink-summary'|'referring-domains'|'domain-intersection';
export type ProjectionResult={kind:ProjectionKind;rows:number;replayed:boolean;operationId:string};
export function providerMarket(locationName:string|undefined,languageName:string|undefined):Record<string,Json>{
    if(!locationName?.trim()||!languageName?.trim())throw new Error('Explicit provider locationName and languageName are required; business geography and language codes are not provider names');
    const market={location_name:locationName,language_name:languageName};assertJson(market);return market;
}
export function asSiteContext(owner:SiteOwner,extra:Pick<Extract<ProviderContext,{kind:'site'}>,'market'|'keywordIds'|'manifest'>={}):Extract<ProviderContext,{kind:'site'}>{
    return {kind:'site',siteId:owner.siteId,siteUrl:owner.siteUrl,domainId:owner.domainId,organisationId:owner.organisationId,...extra};
}
export async function getSiteContext(siteUrl:string):Promise<SiteOwner>{
    const rows=await centralQuery(`SELECT s.id AS "siteId",s.gsc_property AS "siteUrl",d.id AS "domainId",d.organisation_id AS "organisationId",d.name AS domain
        FROM seo.site s JOIN core.domains d ON d.id=s.domain_id WHERE s.gsc_property=$1`,[siteUrl]);
    if(rows.length!==1)throw new Error('An exact unique existing canonical site/property/core mapping is required; no site or organisation is invented');
    return rows[0] as SiteOwner;
}
export async function getMappedKeywords(owner:SiteOwner,terms:string[]):Promise<{mapped:Record<string,string>;unmapped:string[];ambiguous:string[]}>{
    const rows=await centralQuery<{id:string;query:string}>('SELECT id,query FROM seo.keyword WHERE site_id=$1 AND query=ANY($2::text[])',[owner.siteId,terms]);
    const grouped=new Map<string,string[]>();for(const row of rows)grouped.set(row.query,[...(grouped.get(row.query)??[]),row.id]);
    const mapped:Record<string,string>=Object.create(null),unmapped:string[]=[],ambiguous:string[]=[];
    for(const term of [...new Set(terms)]){const ids=grouped.get(term)??[];if(ids.length===1)mapped[term]=ids[0]!;else if(ids.length)ambiguous.push(term);else unmapped.push(term);}
    return {mapped,unmapped,ambiguous};
}
export async function knownVolumeKeywords(owner:SiteOwner,market:Record<string,Json>,terms:string[]):Promise<string[]>{
    const rows=await centralQuery<{query:string;search_volume:string|null}>(`SELECT DISTINCT ON(k.query) k.query,m.search_volume::text
        FROM seo.obs_keyword_metrics_by_market_latest m JOIN seo.keyword k ON k.id=m.keyword_id
        WHERE m.site_id=$1 AND m.market_fingerprint=$2 AND k.query=ANY($3::text[])
        ORDER BY k.query,m.collected_at DESC,m.id DESC`,[owner.siteId,fingerprint(market),terms]);
    return rows.filter(r=>r.search_volume!==null).map(r=>r.query);
}
const shape:Record<ProjectionKind,string>={
    'keyword-volume':'SELECT provider_operation_id,market_requested,market_resolved,competition_label,low_bid_usd,high_bid_usd,monthly_searches FROM seo.obs_keyword_metrics LIMIT 0',
    'backlink-summary':'SELECT provider_operation_id,referring_main_domains FROM seo.obs_backlink_summary LIMIT 0',
    'referring-domains':'SELECT provider_operation_id,target_domain,backlinks,dofollow_backlinks,first_seen_original,last_seen_original FROM seo.obs_referring_domain LIMIT 0',
    'domain-intersection':'SELECT provider_operation_id,total_count FROM seo.obs_domain_intersection_snapshot LIMIT 0',
};
async function verifyOwner(client:pg.PoolClient,context:Extract<ProviderContext,{kind:'site'}>){
    const rows=await client.query(`SELECT s.id FROM seo.site s JOIN core.domains d ON d.id=s.domain_id
        WHERE s.id=$1 AND s.gsc_property=$2 AND d.id=$3 AND d.organisation_id=$4
        AND (SELECT count(*) FROM seo.site WHERE gsc_property=$2)=1 FOR SHARE OF s`,[context.siteId,context.siteUrl,context.domainId,context.organisationId]);
    if(rows.rowCount!==1)throw new Error('Canonical mapping changed; charged private receipt is retained, but facts cannot be projected');
    for(const [term,id]of Object.entries(context.keywordIds??{})){
        const k=await client.query('SELECT id FROM seo.keyword WHERE id=$1 AND site_id=$2 AND query=$3 FOR SHARE',[id,context.siteId,term]);
        if(k.rowCount!==1)throw new Error('Keyword mapping changed; private receipt is retained without fabricated dimension rows');
    }
}
/** Schema/identity/INSERT checks happen before a new wrapper can spend. */
export async function preflightProjection(context:ProviderContext,kind:ProjectionKind):Promise<void>{
    if(context.kind!=='site')throw new Error('Global research stays in private receipts, not site-scoped observations');
    await centralWrite(async client=>{
        await verifyOwner(client,context);await client.query(shape[kind]);
        const tables=['seo.provider_fact_projection','seo.collection_run'];
        if(kind==='domain-intersection'){
            const fn=(await client.query("SELECT has_function_privilege(current_user,'seo.record_provider_domain_intersection(uuid,uuid)','EXECUTE') ok")).rows[0];
            if(!fn?.ok)throw new Error('Validating native intersection writer is unavailable; no provider request sent');
        }else tables.push(kind==='keyword-volume'?'seo.obs_keyword_metrics':kind==='backlink-summary'?'seo.obs_backlink_summary':'seo.obs_referring_domain');
        for(const table of tables){const row=(await client.query("SELECT has_table_privilege(current_user,$1,'INSERT') AND has_table_privilege(current_user,$1,'SELECT') ok",[table])).rows[0];if(!row?.ok)throw new Error(`Native projection privileges unavailable for ${table}; no provider request sent`);}
        await client.query('SELECT provider_operation_id,cost_usd FROM seo.collection_run LIMIT 0');
        await client.query('SELECT provider_operation_id,kind,result_fingerprint FROM seo.provider_fact_projection LIMIT 0');
    });
}
function requestedMarket(task:Record<string,Json>):Record<string,Json>{return Object.fromEntries(Object.entries(task).filter(([k])=>['location_name','location_code','language_name','language_code'].includes(k)));}
function resolvedMarket(envelope:any,facts:ReturnType<typeof parseKeywordVolumes>,task:Record<string,Json>):Record<string,Json>|null{
    if(!facts.length)return null;
    let market:Record<string,Json>|null=null;
    for(const row of envelope.tasks[0].result){
        if(!Number.isSafeInteger(row.location_code)||row.location_code<1||typeof row.language_code!=='string'||!row.language_code.trim())throw new Error('Provider did not return an explicit resolved location/language code; charged raw receipt retained');
        const data=envelope.tasks[0].data;
        if(data!=null&&(typeof data!=='object'||Array.isArray(data)))throw new Error('Invalid provider task market echo');
        if(task.location_code!=null&&row.location_code!==task.location_code)throw new Error('Resolved provider location code differs from the explicit requested code');
        if(task.language_code!=null&&row.language_code!==task.language_code)throw new Error('Resolved provider language code differs from the explicit requested code');
        for(const [name,code] of [['location_name','location_code'],['language_name','language_code']] as const){
            if(data?.[code]!=null&&data[code]!==row[code])throw new Error('Provider task echo and result market code disagree');
            if(task[name]!=null){
                const echoes=[data?.[name],row[name]].filter(v=>v!=null);
                if(echoes.some(v=>v!==task[name]))throw new Error('Provider echoed a conflicting requested market name');
            }
        }
        const next={location_code:row.location_code,language_code:row.language_code};assertJson(next);
        if(market&&fingerprint(market)!==fingerprint(next))throw new Error('Provider returned mixed resolved markets for one explicit request');market=next;
        if(row.search_partners!=null&&row.search_partners!==false)throw new Error('Provider search-partner scope differs from the requested false contract');
    }
    return market;
}
/** Only a successful immutable site-owned receipt can create canonical facts. */
export async function projectProviderFacts(operationId:string):Promise<ProjectionResult>{
    return centralWrite(async client=>{
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`provider-projection:${operationId}`]);
        const row=(await client.query(`SELECT r.endpoint,r.request_body,r.request_context,r.created_at::text AS started_at,
            e.response_body,e.response_fingerprint,e.cost_usd::text AS cost_usd,e.recorded_at::text AS collected_at,
            (e.recorded_at AT TIME ZONE 'UTC')::date::text AS observed_at
            FROM seo_private.provider_request r JOIN seo_private.provider_request_event e ON e.operation_id=r.operation_id AND e.phase='response'
            WHERE r.operation_id=$1 AND e.receipt->>'status'='succeeded' AND e.cost_usd IS NOT NULL`,[operationId])).rows[0];
        if(!row)throw new Error('No successful charged provider receipt is available for native projection; no request was sent by this operation');
        const context=row.request_context as ProviderContext;
        if(context.kind!=='site')throw new Error('Arbitrary global research cannot invent a site or native keyword observation');
        await verifyOwner(client,context);
        const task=JSON.parse(row.request_body)[0] as Record<string,Json>;
        const envelope=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(row.response_body));
        const kind:ProjectionKind=row.endpoint.includes('/search_volume/')?'keyword-volume':row.endpoint.includes('/summary/')?'backlink-summary':row.endpoint.includes('/domain_intersection/')?'domain-intersection':'referring-domains';
        let facts:any,market:Record<string,Json>|null=null,resolved:Record<string,Json>|null=null;
        if(kind==='keyword-volume'){
            facts=parseKeywordVolumes(envelope,row.response_body,task.keywords as string[]);
            if(task.search_partners!==false)throw new Error('Native volume projection requires explicit search_partners=false; raw research receipt retained');
            market=requestedMarket(task);if(!context.market||fingerprint(context.market)!==fingerprint(market))throw new Error('Requested site market binding changed');
            resolved=resolvedMarket(envelope,facts,task);
            for(const fact of facts)if(!Object.hasOwn(context.keywordIds??{},fact.keyword))throw new Error('Returned term has no explicit existing keyword identity; receipt retained');
        }else if(kind==='backlink-summary')facts=parseBacklinkSummary(envelope,String(task.target));
        else if(kind==='referring-domains')facts=parseReferringDomains(envelope,String(task.target));
        else facts=parseDomainIntersection(envelope,{targets:task.targets as Record<string,string>,excludeTargets:task.exclude_targets as string[],limit:Number(task.limit)});
        const fingerprintFacts=kind==='keyword-volume'?facts.map((f:any)=>{const {cpcUsd,...rest}=f;return cpcUsd===null?rest:{...rest,cpcUsd};}):facts;
        const hash=fingerprint({kind,facts:fingerprintFacts,market,resolved,response:row.response_fingerprint} as Json);
        const held=(await client.query('SELECT kind,row_count,result_fingerprint FROM seo.provider_fact_projection WHERE provider_operation_id=$1',[operationId])).rows[0];
        if(held){if(held.result_fingerprint!==hash||held.kind!==kind)throw new Error('Committed native projection differs from immutable receipt');return {kind,rows:held.row_count,replayed:true,operationId};}
        const count=kind==='backlink-summary'?1:kind==='domain-intersection'?facts.items.length:facts.length;
        const run=(await client.query(`INSERT INTO seo.collection_run(site_id,source,collector,status,outcome,evidence_rows,api_calls,cost_cents,cost_usd,started_at,finished_at,provider_operation_id)
            VALUES($1,'dataforseo',NULL,'ok','ok',$2,1,NULL,$3,$4,$5,$6) RETURNING id`,[context.siteId,count+(kind==='domain-intersection'?2:1),row.cost_usd,row.started_at,row.collected_at,operationId])).rows[0].id;
        const common=[context.siteId,row.observed_at,row.collected_at,run,operationId];
        if(kind==='keyword-volume')for(const f of facts){
            const seasonality=f.monthly===null||f.monthly.some((m:any)=>m.volume===null)?null:f.monthly.map((m:any)=>m.volume);
            let cpcCents:number|null=null;
            if(f.cpcUsd!==null){const [whole,fraction='']=f.cpcUsd.split('.');if(fraction.length<=2){const cents=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')||'0');if(cents<=2147483647n)cpcCents=Number(cents);}}
            await client.query(`INSERT INTO seo.obs_keyword_metrics(site_id,observed_at,collected_at,collection_run_id,provider_operation_id,source,keyword_id,search_volume,competition,cpc_cents,difficulty,seasonality,market_requested,market_resolved,market_fingerprint,competition_label,competition_index_raw,low_bid_usd,high_bid_usd,monthly_searches)
                VALUES($1,$2,$3,$4,$5,'dataforseo',$6,$7,$8,$18,NULL,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,[...common,context.keywordIds![f.keyword],f.searchVolume,f.competitionIndex,seasonality===null?null:JSON.stringify(seasonality),market,resolved,fingerprint(market!),f.competitionLabel,f.competitionIndexRaw,f.lowBidUsd,f.highBidUsd,f.monthly===null?null:JSON.stringify(f.monthly),cpcCents]);
        }else if(kind==='backlink-summary'){
            const f=facts;await client.query(`INSERT INTO seo.obs_backlink_summary(site_id,observed_at,collected_at,collection_run_id,provider_operation_id,source,target_domain,referring_domains,backlinks,rank,spam_score,broken_backlinks,referring_main_domains)
                VALUES($1,$2,$3,$4,$5,'dataforseo',$6,$7,$8,$9,$10,$11,$12)`,[...common,f.target,f.referringDomains,f.backlinks,f.rank,f.spamScore,f.brokenBacklinks,f.referringMainDomains]);
        }else if(kind==='referring-domains')for(const f of facts){
            await client.query(`INSERT INTO seo.obs_referring_domain(site_id,observed_at,collected_at,collection_run_id,provider_operation_id,source,target_domain,referring_domain,rank,spam_score,first_seen,last_seen,anchors,backlinks,dofollow_backlinks,first_seen_original,last_seen_original)
                VALUES($1,$2,$3,$4,$5,'dataforseo',$6,$7,$8,$9,$10,$11,NULL,$12,$13,$14,$15)`,[...common,f.target,f.domain,f.rank,f.spamScore,f.firstSeen?.slice(0,10)??null,f.lastSeen?.slice(0,10)??null,f.backlinks,f.dofollowBacklinks,f.firstSeen,f.lastSeen]);
        }else {
            const actual=(await client.query('SELECT seo.record_provider_domain_intersection($1,$2) AS rows',[operationId,run])).rows[0].rows;
            if(actual!==facts.items.length)throw new Error('Validated intersection writer and parsed receipt counts disagree');
        }
        await client.query(`INSERT INTO seo.provider_fact_projection(provider_operation_id,site_id,kind,collection_run_id,market_fingerprint,market_requested,market_resolved,result_fingerprint,row_count,collected_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[operationId,context.siteId,kind,run,market?fingerprint(market):null,market,resolved,hash,count,row.collected_at]);
        return {kind,rows:count,replayed:false,operationId};
    });
}
