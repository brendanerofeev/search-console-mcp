import { centralQuery } from '../store/central.js';
export type IndexCoverageOptions={siteUrl:string;state?:string;listUrls?:boolean;limit?:number};
/** Policy, not a measured business fact. Stale evidence is never reported as a current defect. */
export const INSPECTION_FRESH_DAYS=30;
export async function readCentralIndexCoverage(args:IndexCoverageOptions, now=new Date()){
 const limit=args.limit??100;if(!Number.isInteger(limit)||limit<1||limit>5000)throw Error('limit must be 1..5000');
 const [snapshot]=await centralQuery<{inspections:any[];discoveries:any[]}>(`select
  coalesce((select jsonb_agg(x order by x.url) from (select url,verdict,coverage_state,coverage_detail,last_crawl_time_original,last_crawled_at,
   inspection_evidence_at,evidence_scope,captured_at from seo.index_status_current where gsc_property=$1) x),'[]'::jsonb) inspections,
  coalesce((select jsonb_agg(x order by x.url) from (select url,membership,first_seen_at,last_seen_at from seo.url_discovery_current where gsc_property=$1) x),'[]'::jsonb) discoveries`,[args.siteUrl]);
 const inspections=snapshot?.inspections??[], discoveries=snapshot?.discoveries??[];
 const timestamp=(v:unknown)=>{const d=v instanceof Date?v:new Date(String(v));return Number.isFinite(d.getTime())?d:null;};
 const cutoff=now.getTime()-INSPECTION_FRESH_DAYS*86400000;
 const fresh=inspections.filter(r=>{const d=timestamp(r.inspection_evidence_at);return d&&d.getTime()>=cutoff&&d.getTime()<=now.getTime();});
 const freshSet=new Set(fresh);
 const stale=inspections.filter(r=>!freshSet.has(r));
 const known=new Set(inspections.map(r=>r.url));
 const never=discoveries.filter(r=>!known.has(r.url));
 const isIndexed=(r:any)=>r.coverage_state==='indexed';
 const isNotIndexed=(r:any)=>r.coverage_state==='excluded'||r.coverage_state==='error';
 const states=new Map<string,{verdict:string|null;coverage_state:string;count:number}>();
 for(const r of fresh){const state=r.coverage_detail??r.coverage_state;const key=JSON.stringify([r.verdict,state]);const held=states.get(key);if(held)held.count++;else states.set(key,{verdict:r.verdict,coverage_state:state,count:1});}
 const ages=inspections.map(r=>timestamp(r.inspection_evidence_at)).filter((d):d is Date=>!!d&&d.getTime()<=now.getTime());
 const last=ages.length?new Date(ages.reduce((latest,d)=>Math.max(latest,d.getTime()),-Infinity)).toISOString():null;
 const payload:Record<string,unknown>={siteUrl:args.siteUrl,source:'central-seo',evidenceAvailable:inspections.length>0||discoveries.length>0,scope:'fresh-inspections; discovery is historical-known, not current sitemap inventory',
  discovered:discoveries.length,inspected:fresh.length,indexed:fresh.filter(isIndexed).length,notIndexed:fresh.filter(isNotIndexed).length,
  unknownInspectionStatus:fresh.filter(r=>!isIndexed(r)&&!isNotIndexed(r)).length,notYetInspected:never.length,staleInspections:stale.length,
  byState:[...states.values()].sort((a,b)=>b.count-a.count),lastSync:last,
  freshness:{policyDays:INSPECTION_FRESH_DAYS,asOf:now.toISOString(),lastInspectionRecordedAt:last,clock:'original inspection record, not last Google crawl or rank sync'},
  historicalKnown:{discovered:discoveries.length,everInspected:inspections.length,lastKnownIndexed:inspections.filter(isIndexed).length,lastKnownNotIndexed:inspections.filter(isNotIndexed).length,
   unknownCurrentMembership:discoveries.filter(r=>r.membership==='unknown').length},
  caveat:'Missing or stale inspection is unknown, not evidence of a current indexing defect. Imported cache evidence does not enroll pages into the native grading cohort.'};
 if(args.listUrls){const matches=(r:any)=>!args.state||r.coverage_detail===args.state||r.coverage_state===args.state;
  const shape=(r:any)=>({url:r.url,verdict:r.verdict,coverage_state:r.coverage_detail??r.coverage_state,last_crawl_time:r.last_crawl_time_original??r.last_crawled_at,
   inspected_at:timestamp(r.inspection_evidence_at)?.toISOString()??null,evidence_scope:r.evidence_scope});
  payload.urls=fresh.filter(r=>matches(r)&&(args.state||isNotIndexed(r))).slice(0,limit).map(shape);
  payload.historicalUrls=stale.filter(matches).slice(0,limit).map(shape);
  payload.historicalUrlsScope='stale-or-unknown-age last-known observations; NOT current defects';
  payload.uninspectedUrls=never.slice(0,limit).map(r=>({url:r.url,state:'unknown-never-inspected',currentMembership:r.membership}));
 }
 return payload;
}
