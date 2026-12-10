import {describe,it,expect,vi,beforeEach} from 'vitest';
const query=vi.hoisted(()=>vi.fn());
vi.mock('../src/store/central.js',()=>({centralQuery:query}));
import {readCentralIndexCoverage} from '../src/seo/index-coverage.js';
const now=new Date('2026-12-10T00:00:00Z');
// Do not return the mock: Vitest treats a returned function as a cleanup hook.
beforeEach(()=>{query.mockReset();});
describe('central inspection coverage policy and unknown evidence',()=>{
 it('uses one central snapshot, original inspection age, no rank synchronization or cache-arrival freshness',async()=>{
  query.mockResolvedValue([{inspections:[{url:'fresh',verdict:'NEUTRAL',coverage_state:'excluded',coverage_detail:'Discovered - currently not indexed',inspection_evidence_at:'2026-12-09T00:00:00Z',captured_at:now.toISOString()},{url:'old',verdict:'FAIL',coverage_state:'error',inspection_evidence_at:'2026-01-01T00:00:00Z',captured_at:now.toISOString()}],discoveries:[{url:'fresh',membership:'unknown'},{url:'old',membership:'unknown'},{url:'never',membership:'unknown'}]}]);
  const p=await readCentralIndexCoverage({siteUrl:'https://example.invalid/prefix/',listUrls:true},now);
  expect(p).toMatchObject({inspected:1,notIndexed:1,staleInspections:1,notYetInspected:1,lastSync:'2026-12-09T00:00:00.000Z',freshness:{policyDays:30}});expect(p.urls).toHaveLength(1);expect(p.historicalUrls).toHaveLength(1);expect(query).toHaveBeenCalledTimes(1);expect(query.mock.calls[0][0]).toContain('seo.index_status_current');expect(query.mock.calls[0][1]).toEqual(['https://example.invalid/prefix/']);
 });
 it('treats missing, future and unknown inspection status as unknown rather than current defects',async()=>{
  query.mockResolvedValue([{inspections:[{url:'unknown',coverage_state:'unknown',verdict:null,inspection_evidence_at:'2026-12-09T00:00:00Z'},{url:'future',coverage_state:'excluded',inspection_evidence_at:'2027-01-01T00:00:00Z'},{url:'noage',coverage_state:'excluded',inspection_evidence_at:null}],discoveries:[]}]);
  const p=await readCentralIndexCoverage({siteUrl:'sc-domain:example.invalid',listUrls:true},now);expect(p).toMatchObject({inspected:1,notIndexed:0,unknownInspectionStatus:1,staleInspections:2});expect(p.urls).toEqual([]);
 });
 it('fails closed on invalid bounds and central failure',async()=>{
  await expect(readCentralIndexCoverage({siteUrl:'x',limit:0},now)).rejects.toThrow('limit');expect(query).not.toHaveBeenCalled();query.mockRejectedValue(Error('central unavailable'));await expect(readCentralIndexCoverage({siteUrl:'x'},now)).rejects.toThrow('central unavailable');
 });
});
