import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {parseBacklinkSummary,parseReferringDomains,parseDomainIntersection,parseKeywordVolumes} from '../src/dataforseo/typed-facts.js';
const envelope=(result:unknown,data?:unknown)=>({status_code:20000,tasks:[{status_code:20000,data,result}]});
describe('public provider example contracts with synthetic identifiers',()=>{
    const examples=JSON.parse(readFileSync(new URL('./fixtures/dataforseo-backlinks-public-examples.json',import.meta.url),'utf8'));
    it('accepts public summary/referral field shapes and preserves unknown dofollow/last-seen',()=>{
        expect(parseBacklinkSummary(examples.summary,'synthetic-owner.example')).toMatchObject({backlinks:41245,referringDomains:12372,brokenBacklinks:209,rank:371});
        expect(parseReferringDomains(examples.referring,'synthetic-owner.example')[0]).toMatchObject({backlinks:9864,dofollowBacklinks:null,lastSeen:null,firstSeen:'2021-10-16 16:46:16 +00:00'});
    });
    it('accepts the real per-target intersection shape including WWW referring hosts',()=>{
        expect(parseDomainIntersection(examples.intersection,{targets:{1:'comp-one.example',2:'comp-two.example'},excludeTargets:['synthetic-owner.example'],limit:5})).toEqual({total:40921,items:[{domain:'www.synthetic-referrer.example',backlinks:547276,rank:0,spamScore:0,competitorsLinked:2}]});
    });
    it('accepts code-only volume response data and exact public-example CPC',()=>{
        const fixture=JSON.parse(readFileSync(new URL('./fixtures/dataforseo-volume-public-example.json',import.meta.url),'utf8'));
        expect(fixture.response.tasks[0].data.location_name).toBeUndefined();
        expect(parseKeywordVolumes(fixture.response,new TextEncoder().encode(JSON.stringify(fixture.response)),['synthetic volume example'])[0]).toMatchObject({keyword:'synthetic volume example',cpcUsd:'7.95',lowBidUsd:'1.69',highBidUsd:'10.04'});
    });
    it('rejects actual target contradictions without requiring absent name echoes',()=>{
        expect(()=>parseBacklinkSummary(envelope([{target:'wrong.example',backlinks:1,referring_domains:1}]),'expected.example')).toThrow('conflicting');
        expect(()=>parseReferringDomains(envelope([{items:[]}],{target:'wrong.example'}),'expected.example')).toThrow('conflicting');
    });
    it('rejects unrequested intersection keys, changed scope echoes and over-limit results',()=>{
        const item={domain_intersection:{9:{target:'referrer.example',backlinks:0}}};
        expect(()=>parseDomainIntersection(envelope([{items:[item]}]),{targets:{1:'comp.example'}})).toThrow('unrequested');
        expect(()=>parseDomainIntersection(envelope([{items:[]}],{targets:{1:'wrong.example'}}),{targets:{1:'comp.example'}})).toThrow('conflicting');
        expect(()=>parseDomainIntersection(envelope([{items:[{domain_intersection:{1:{target:'referrer.example'}}}]}]),{targets:{1:'comp.example'},limit:0})).toThrow('limit');
    });
});
