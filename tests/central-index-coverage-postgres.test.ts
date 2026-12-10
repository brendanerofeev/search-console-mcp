import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import pg from 'pg';
import {randomUUID,createHash} from 'node:crypto';
import {readCentralIndexCoverage} from '../src/seo/index-coverage.js';
import {indexCoverageHandler} from '../src/tools/fluent/tracking.js';
import {closeCentralPool} from '../src/store/central.js';
const target=process.env.INDEX_EVIDENCE_TEST_TARGET;
describe.skipIf(!target)('central index coverage real PostgreSQL synthetic boundary',()=>{
 let site:string,property:string,receivedAt:string;
 const previous=process.env.SEO_DATABASE_URL,legacy=process.env.DATABASE_URL;
 const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
 async function sql(text:string,values:unknown[]=[]){const c=new pg.Client({connectionString:target});await c.connect();try{return await c.query(text,values);}finally{await c.end();}}
 beforeAll(async()=>{
  const u=new URL(target!);if(u.hostname!=='127.0.0.1'||!u.pathname.startsWith('/seo_consolidation_'))throw Error('synthetic local target required');await closeCentralPool();process.env.SEO_DATABASE_URL=target;process.env.DATABASE_URL='postgres://invalid:invalid@127.0.0.1:1/retiring-do-not-use';
  const name=`coverage-${randomUUID()}.example`;property=`sc-domain:${name}`;const org=await sql('insert into core.organisations(name) values($1) returning id',[name]);const domain=await sql('insert into core.domains(organisation_id,name,is_primary) values($1,$2,true) returning id',[org.rows[0].id,name]);site=(await sql("insert into seo.site(domain_id,gsc_property,default_archetype) values($1,$2,'national') returning id",[domain.rows[0].id,property])).rows[0].id;
  receivedAt=new Date().toISOString();
  for(const [suffix,verdict,state,detail,days]of [['indexed','PASS','indexed','Submitted and indexed',1],['defect','NEUTRAL','excluded','Discovered - currently not indexed',2],['unknown',null,'unknown',null,3],['stale','NEUTRAL','excluded','Crawled - currently not indexed',60]] as const){const url=`https://${name}/${suffix}`;const at=new Date(Date.now()-days*86400000).toISOString();await sql(`insert into seo.obs_index_status(site_id,gsc_property,inspection_url,page_id,observed_at,collected_at,original_inspected_at,verdict,coverage_state,coverage_detail,evidence_scope,origin,origin_store,captured_at,source_key,content_fingerprint,source) values($1,$2,$3,null,$4,$5,$5,$6,$7,$8,'imported-cache','search-console-mcp','synthetic-test',$9,$10,$11,'search-console')`,[site,property,url,at.slice(0,10),at,verdict,state,detail,receivedAt,hash(url),hash(url+'content')]);}
  for(const suffix of ['indexed','defect','unknown','stale','never']){const url=`https://${name}/${suffix}`;await sql(`insert into seo.obs_url_discovery(site_id,gsc_property,url,source,discovery_source,first_seen_at,last_seen_at,origin,origin_store,captured_at,source_key,content_fingerprint) values($1,$2,$3,'page-fetch','sitemap',now()-interval '90 days',now()-interval '1 day','search-console-mcp','synthetic-test',$4,$5,$6)`,[site,property,url,receivedAt,hash(url),hash(url+'discovered')]);}
 });
 afterAll(async()=>{await closeCentralPool();if(previous===undefined)delete process.env.SEO_DATABASE_URL;else process.env.SEO_DATABASE_URL=previous;if(legacy===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=legacy;});
 it('counts fresh observed states separately from stale and never-inspected unknown',async()=>{
  const p=await readCentralIndexCoverage({siteUrl:property,listUrls:true});
  expect(p).toMatchObject({source:'central-seo',evidenceAvailable:true,discovered:5,inspected:3,indexed:1,notIndexed:1,unknownInspectionStatus:1,notYetInspected:1,staleInspections:1,historicalKnown:{everInspected:4,lastKnownNotIndexed:2,unknownCurrentMembership:5}});
  expect(p.urls).toHaveLength(1);expect(p.historicalUrls).toHaveLength(1);expect(p.uninspectedUrls).toHaveLength(1);expect(Date.parse(p.lastSync as string)).toBeLessThan(Date.parse(receivedAt));
  const sum=(p.byState as Array<{count:number}>).reduce((a,r)=>a+r.count,0);expect(sum).toBe(3);
 });
 it('matches raw Google state and normalized state consistently within fresh scope',async()=>{
  for(const state of ['Discovered - currently not indexed','excluded']){const p=await readCentralIndexCoverage({siteUrl:property,listUrls:true,state});expect(p.urls).toHaveLength(1);}
  const stale=await readCentralIndexCoverage({siteUrl:property,listUrls:true,state:'Crawled - currently not indexed'});expect(stale.urls).toEqual([]);expect(stale.historicalUrls).toHaveLength(1);
 });
 it('preserves exact property identity and exposes no-evidence as unknown, not successful zero',async()=>{
  const p=await readCentralIndexCoverage({siteUrl:property.replace('sc-domain:','https://')+'/'});expect(p).toMatchObject({evidenceAvailable:false,inspected:0,indexed:0,notIndexed:0});
 });
 it('exercises actual MCP handler and proves no fallback to deliberately broken legacy DSN',async()=>{
  const result=await indexCoverageHandler({siteUrl:property,listUrls:true});expect(JSON.parse(result.content[0].text)).toMatchObject({source:'central-seo',inspected:3,notYetInspected:1});
  expect((await sql('select count(*) from seo.obs_index_status_latest where site_id=$1',[site])).rows[0].count).toBe('0');expect((await sql('select count(*) from seo.page where site_id=$1',[site])).rows[0].count).toBe('0');
 });
 it('fails explicitly when central configuration is absent, without legacy access',async()=>{
  await closeCentralPool();delete process.env.SEO_DATABASE_URL;
  try{await expect(readCentralIndexCoverage({siteUrl:property})).rejects.toThrow('SEO_DATABASE_URL is required');}finally{process.env.SEO_DATABASE_URL=target;}
 });
});
