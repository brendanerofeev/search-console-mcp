import {describe,it,expect,vi,beforeEach} from 'vitest';
/** Library tests exercise paid guards/receipt replay; handlers must preserve caller intent. */
const {gap,prospects,report,profile}=vi.hoisted(()=>({gap:vi.fn(),prospects:vi.fn(),report:vi.fn(),profile:vi.fn()}));
vi.mock('../src/dataforseo/backlinks.js',()=>({linkGap:gap,linkProspects:prospects,backlinkReport:report}));
vi.mock('../src/store/profiles.js',()=>({getProfile:profile}));
import {linkGapHandler,linkProspectsHandler,backlinkReportHandler} from '../src/tools/fluent/backlinks.js';
const siteUrl='sc-domain:synthetic.example',operationId='11111111-1111-4111-8111-111111111111';
const parse=(value:{content:Array<{text:string}>})=>JSON.parse(value.content[0].text);
beforeEach(()=>{vi.resetAllMocks();gap.mockResolvedValue({domains:[]});prospects.mockResolvedValue({prospects:[]});report.mockResolvedValue({competitors:[]});});
describe('native backlink tool intent forwarding',()=>{
    it.each([linkGapHandler,linkProspectsHandler,backlinkReportHandler])('rejects a missing caller operation id before library/profile access',async handler=>{
        await expect(handler({siteUrl})).rejects.toThrow('operationId');
        expect(gap).not.toHaveBeenCalled();expect(prospects).not.toHaveBeenCalled();expect(report).not.toHaveBeenCalled();expect(profile).not.toHaveBeenCalled();
    });
    it.each([linkGapHandler,linkProspectsHandler,backlinkReportHandler])('rejects an invalid operation id rather than generating one',async handler=>{
        await expect(handler({siteUrl,operationId:'new-id'})).rejects.toThrow('operationId');
        expect(gap).not.toHaveBeenCalled();expect(prospects).not.toHaveBeenCalled();expect(report).not.toHaveBeenCalled();
    });
    it('forwards report extras and stable root without pre-resolving mutable profile competitors',async()=>{
        await backlinkReportHandler({siteUrl,operationId,competitors:['https://www.comp.example/']});
        expect(report).toHaveBeenCalledWith(siteUrl,['https://www.comp.example/'],{operationId});expect(profile).not.toHaveBeenCalled();
    });
    it('forwards explicit gap limit and requested competitors',async()=>{
        await linkGapHandler({siteUrl,operationId,competitors:['comp.example'],limit:5});
        expect(gap).toHaveBeenCalledWith(siteUrl,['comp.example'],5,{operationId});
    });
    it('forwards prospect tuning as part of the same root intent',async()=>{
        await linkProspectsHandler({siteUrl,operationId,competitors:['comp.example'],perCompetitor:50,limit:10,maxSpamScore:5});
        expect(prospects).toHaveBeenCalledWith(siteUrl,['comp.example'],{operationId,perCompetitor:50,limit:10,maxSpamScore:5});
    });
    it('leaves profile fallback and no-work binding to the replay-aware library',async()=>{
        await linkGapHandler({siteUrl,operationId});await linkProspectsHandler({siteUrl,operationId});await backlinkReportHandler({siteUrl,operationId});
        expect(gap).toHaveBeenCalledWith(siteUrl,[],40,{operationId});
        expect(prospects).toHaveBeenCalledWith(siteUrl,[],{operationId,perCompetitor:undefined,limit:undefined,maxSpamScore:undefined});
        expect(report).toHaveBeenCalledWith(siteUrl,[],{operationId});expect(profile).not.toHaveBeenCalled();
    });
    it('returns durable no-work metadata without representing unknown comparison totals as zero',async()=>{
        gap.mockResolvedValue({operationId,status:'not-dispatched',chargeState:'not-dispatched',total:null,domains:[],costUsdExact:null,note:'No comparison set; nothing was charged.'});
        const out=parse(await linkGapHandler({siteUrl,operationId}));
        expect(out).toMatchObject({operationId,status:'not-dispatched',total:null,costUsdExact:null});
    });
    it('surfaces stored-receipt recovery failures without manufacturing another intent',async()=>{
        gap.mockRejectedValue(new Error(`Recover operationId ${operationId}; no new id`));
        await expect(linkGapHandler({siteUrl,operationId})).rejects.toThrow(operationId);expect(gap).toHaveBeenCalledTimes(1);
    });
});
