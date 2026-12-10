import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderContext, StoredProviderRequest } from '../src/dataforseo/receipts.js';

const mocks = vi.hoisted(() => ({
    call: vi.fn(), request: vi.fn(), receipt: vi.fn(), noWork: vi.fn(),
    market: vi.fn(), owner: vi.fn(), context: vi.fn(), mapped: vi.fn(), known: vi.fn(),
    preflight: vi.fn(), project: vi.fn(), report: vi.fn(), dispatch: vi.fn(),
    roots: new Map<string, StoredProviderRequest>(),
}));
vi.mock('../src/dataforseo/client.js', () => ({ call: mocks.call }));
vi.mock('../src/dataforseo/receipts.js', () => ({
    getDataForSeoRequest: mocks.request, getDataForSeoReceipt: mocks.receipt, recordNoWorkOperation: mocks.noWork,
}));
vi.mock('../src/dataforseo/native-facts.js', () => ({
    providerMarket: mocks.market, getSiteContext: mocks.owner, asSiteContext: mocks.context,
    getMappedKeywords: mocks.mapped, knownVolumeKeywords: mocks.known,
    preflightProjection: mocks.preflight, projectProviderFacts: mocks.project,
}));
vi.mock('../src/seo/aggregate.js', () => ({ buildKeywordReport: mocks.report }));

import { keywordVolumes, enrichCandidates } from '../src/dataforseo/volume.js';
import { keywordVolumeHandler, keywordVolumeEnrichHandler } from '../src/tools/fluent/volume.js';

const operationId = '11111111-1111-4111-8111-111111111111';
const siteUrl = 'sc-domain:example.test';
const options = { operationId, locationName: 'New Zealand', languageName: 'English' };
const market = { location_name: 'New Zealand', language_name: 'English' };
const endpoint = '/keywords_data/google_ads/search_volume/live';
const owner = { siteId: '22222222-2222-4222-8222-222222222222', siteUrl, domainId: 12, organisationId: 34, domain: 'example.test' };
const keywordId = '33333333-3333-4333-8333-333333333333';
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function response(rawRows: string) {
    const raw = `{"status_code":20000,"tasks":[{"status_code":20000,"result":${rawRows}}]}`;
    return {
        operationId, replayed: true, envelope: JSON.parse(raw), responseBody: new TextEncoder().encode(raw),
        receipt: {
            status: 'succeeded', chargeState: 'charged', costUsdExact: '0.01234567890123456789',
            operationId, providerTaskId: 'provider-task',
        },
    };
}
function bind(root: StoredProviderRequest) {
    const existing = mocks.roots.get(root.operationId);
    if (existing && JSON.stringify(existing) !== JSON.stringify(root)) throw new Error(`Operation ${root.operationId} binding mismatch; no dispatch`);
    if (!existing) mocks.roots.set(root.operationId, clone(root));
    return Boolean(existing);
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.roots.clear();
    mocks.market.mockImplementation((locationName, languageName) => ({ location_name: locationName, language_name: languageName }));
    mocks.owner.mockResolvedValue(owner);
    mocks.context.mockImplementation((identity, extra) => ({
        kind: 'site', siteId: identity.siteId, siteUrl: identity.siteUrl,
        domainId: identity.domainId, organisationId: identity.organisationId, ...extra,
    }));
    mocks.report.mockResolvedValue({ keywords: [{ keyword: 'Alpha' }, { keyword: 'unmapped' }, { keyword: 'measured' }] });
    mocks.mapped.mockResolvedValue({ mapped: { alpha: keywordId, measured: 'measured-id' }, unmapped: ['unmapped'], ambiguous: [] });
    mocks.known.mockResolvedValue(['measured']);
    mocks.request.mockImplementation(async id => mocks.roots.get(id) ?? null);
    mocks.receipt.mockResolvedValue(response('[{"keyword":"alpha","search_volume":10}]'));
    mocks.preflight.mockResolvedValue(undefined);
    mocks.project.mockResolvedValue({ kind: 'keyword-volume', rows: 1, replayed: false, operationId });
    mocks.call.mockImplementation(async (path: string, task: Record<string, unknown>, opts: { operationId: string; context: ProviderContext }) => {
        const replayed = bind({ operationId: opts.operationId, endpoint: path, task, context: opts.context });
        if (!replayed) mocks.dispatch();
        return {
            result: [{ keyword: 'deliberately-not-the-raw-receipt', search_volume: 999 }],
            operationId: opts.operationId, replayed, cost: 0.012345678901234568,
            costUsdExact: '0.01234567890123456789', providerTaskId: 'provider-task',
        };
    });
    mocks.noWork.mockImplementation(async (input: { operationId: string; endpoint: string; context: ProviderContext }) => ({
        operationId: input.operationId, replayed: bind({ ...input, task: null }),
        receipt: { status: 'not-dispatched', reason: 'no-eligible-mapped-terms', chargeState: 'not-dispatched', costUsdExact: null },
        envelope: null, responseBody: null,
    }));
});

describe('private arbitrary keyword volume research', () => {
    it.each([
        {}, { locationName: 'New Zealand', languageName: 'English' },
        { operationId }, { operationId, locationName: 'New Zealand' },
        { operationId, languageName: 'English' }, { ...options, languageName: ' ' },
        { ...options, operationId: 'not-a-uuid' }, { ...options, locationName: '' },
    ])('refuses missing operation/explicit market before any client access: %j', async opts => {
        await expect(keywordVolumes(['arbitrary words'], opts)).rejects.toThrow();
        await expect(enrichCandidates(siteUrl, opts)).rejects.toThrow();
        expect(mocks.call).not.toHaveBeenCalled();
        expect(mocks.request).not.toHaveBeenCalled();
        expect(mocks.owner).not.toHaveBeenCalled();
    });

    it('normalizes/sorts the bound manifest and uses raw receipt facts without inventing an owner', async () => {
        mocks.receipt.mockResolvedValue(response('[{"keyword":"any words","search_volume":0,"competition":"LOW","competition_index":25,"low_top_of_page_bid":0.1234567890123456789,"high_top_of_page_bid":2.5,"monthly_searches":[{"year":2026,"month":1,"search_volume":null}]},{"keyword":"null term","search_volume":null}]'));
        const result = await keywordVolumes([' Null TERM ', 'Any   WORDS', 'any words', 'missing'], options);
        const requested = ['any words', 'missing', 'null term'];
        expect(mocks.call).toHaveBeenCalledWith(endpoint, {
            keywords: requested, ...market, search_partners: false,
        }, {
            operationId, context: {
                kind: 'global-research', purpose: 'keyword-volume', manifest: {
                    tool: 'keyword-volume', version: 1,
                    callParameters: { keywords: requested, locationName: options.locationName, languageName: options.languageName },
                    eligibility: { requestedTerms: requested },
                },
            },
        });
        expect(result.volumes[0]).toMatchObject({
            keyword: 'any words', searchVolume: 0, competition: 'LOW', competitionIndex: 0.25,
            competitionIndexRaw: 25, lowBidUsd: '0.1234567890123456789', lowBid: null,
            highBidUsd: '2.5', highBid: 2.5, monthly: [{ year: 2026, month: 1, volume: null }],
        });
        expect(result.volumes[1]).toMatchObject({ searchVolume: null, monthly: null });
        expect(result).toMatchObject({ market, notReturned: ['missing'], costUsdExact: '0.01234567890123456789', operationId, chargeState: 'charged' });
        expect(mocks.receipt).toHaveBeenCalledWith(operationId);
        for (const helper of [mocks.owner, mocks.context, mocks.mapped, mocks.known, mocks.preflight, mocks.project, mocks.report]) {
            expect(helper).not.toHaveBeenCalled();
        }
    });

    it('rejects empty and >1000 unique terms rather than silently truncating', async () => {
        await expect(keywordVolumes(['  '], options)).rejects.toThrow('1..1000');
        await expect(keywordVolumes(Array.from({ length: 1001 }, (_, i) => `term ${i}`), options)).rejects.toThrow('never silently truncated');
        expect(mocks.call).not.toHaveBeenCalled();
    });

    it('accepts 1000 unique terms and collapses duplicate batches before the bound', async () => {
        const words = Array.from({ length: 1000 }, (_, i) => `term ${i}`);
        mocks.receipt.mockResolvedValue(response('[]'));
        const result = await keywordVolumes([...words, 'TERM  1'], options);
        expect(result.requestedTerms).toHaveLength(1000);
        expect(result.notReturned).toHaveLength(1000);
        expect(result.volumes).toEqual([]);
    });
});

describe('native mapped candidate enrichment', () => {
    it('reads the root first, computes centrally, excludes measured/unmapped terms, and preflights before paid call', async () => {
        const result = await enrichCandidates(siteUrl, options);
        expect(mocks.request).toHaveBeenCalledWith(operationId);
        expect(mocks.request.mock.invocationCallOrder[0]).toBeLessThan(mocks.report.mock.invocationCallOrder[0]);
        expect(mocks.report).toHaveBeenCalledWith({ siteUrl, limit: 1000, persist: false });
        expect(mocks.mapped).toHaveBeenCalledWith(owner, ['alpha', 'measured', 'unmapped']);
        expect(mocks.known).toHaveBeenCalledWith(owner, market, ['alpha', 'measured']);
        expect(mocks.preflight.mock.invocationCallOrder[0]).toBeLessThan(mocks.call.mock.invocationCallOrder[0]);
        const root = mocks.roots.get(operationId)!;
        expect(root.task).toEqual({ keywords: ['alpha'], ...market, search_partners: false });
        expect(root.context).toMatchObject({ kind: 'site', market, keywordIds: { alpha: keywordId }, manifest: {
            tool: 'keyword-volume-enrich', version: 1,
            callParameters: { siteUrl, locationName: options.locationName, languageName: options.languageName, limit: 1000 },
            eligibility: { candidateTerms: ['alpha', 'measured', 'unmapped'], eligibleTerms: ['alpha'], unmappedTerms: ['unmapped'], alreadyMeasuredTerms: ['measured'] },
        } });
        expect(result).toMatchObject({ enriched: 1, withVolume: 1, zeroVolume: [], unmappedTerms: ['unmapped'], alreadyMeasured: ['measured'], notReturned: [], operationId });
        expect(mocks.project).toHaveBeenCalledWith(operationId);
        expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    });

    it('reconstructs the original task and context before any eligibility recomputation', async () => {
        await enrichCandidates(siteUrl, options);
        const original = clone(mocks.roots.get(operationId));
        for (const helper of [mocks.owner, mocks.report, mocks.mapped, mocks.known, mocks.preflight]) {
            helper.mockClear();
            helper.mockRejectedValue(new Error('must not recompute during replay'));
        }
        const result = await enrichCandidates(siteUrl, options);
        expect(mocks.roots.get(operationId)).toEqual(original);
        expect(result.replayed).toBe(true);
        for (const helper of [mocks.owner, mocks.report, mocks.mapped, mocks.known, mocks.preflight]) expect(helper).not.toHaveBeenCalled();
        expect(mocks.dispatch).toHaveBeenCalledTimes(1);
        expect(mocks.project).toHaveBeenCalledTimes(2);
    });

    it.each([
        { languageName: 'French' }, { locationName: 'Canada' }, { limit: 1 }, { siteUrl: 'sc-domain:other.test' },
    ])('rejects changed replay options through the same root binding: %j', async change => {
        await enrichCandidates(siteUrl, options);
        const original = clone(mocks.roots.get(operationId)!);
        mocks.report.mockClear(); mocks.mapped.mockClear(); mocks.known.mockClear();
        await expect(enrichCandidates(change.siteUrl ?? siteUrl, { ...options, ...change })).rejects.toThrow('binding mismatch');
        const [path, task, opts] = mocks.call.mock.calls[1];
        expect(path).toBe(original.endpoint);
        expect(task).toEqual(original.task);
        const { callParameters: _old, ...oldManifest } = original.context.manifest!;
        const { callParameters: _current, ...currentManifest } = opts.context.manifest;
        expect(currentManifest).toEqual(oldManifest);
        expect(opts.context.market).toEqual(market);
        expect(mocks.dispatch).toHaveBeenCalledTimes(1);
        expect(mocks.report).not.toHaveBeenCalled();
        expect(mocks.mapped).not.toHaveBeenCalled();
        expect(mocks.known).not.toHaveBeenCalled();
    });

    it('uses a durable no-work helper and replays its snapshot even if candidates change', async () => {
        mocks.mapped.mockResolvedValue({ mapped: {}, unmapped: ['alpha', 'measured', 'unmapped'], ambiguous: [] });
        const first = await enrichCandidates(siteUrl, options);
        expect(first).toMatchObject({ enriched: 0, cost: 0, costUsdExact: null, chargeState: 'no-provider-charge', status: 'not-dispatched', reason: 'no-eligible-mapped-terms', operationId, replayed: false });
        expect(mocks.noWork).toHaveBeenCalledTimes(1);
        expect(mocks.roots.get(operationId)?.task).toBeNull();
        mocks.report.mockResolvedValue({ keywords: [{ keyword: 'new payable term' }] });
        mocks.report.mockClear(); mocks.mapped.mockClear(); mocks.known.mockClear();
        const replay = await enrichCandidates(siteUrl, options);
        expect(replay).toMatchObject({ replayed: true, unmappedTerms: first.unmappedTerms });
        expect(mocks.noWork).toHaveBeenCalledTimes(2);
        await expect(enrichCandidates(siteUrl, { ...options, languageName: 'French' })).rejects.toThrow('binding mismatch');
        expect(mocks.report).not.toHaveBeenCalled();
        expect(mocks.mapped).not.toHaveBeenCalled();
        expect(mocks.known).not.toHaveBeenCalled();
        expect(mocks.call).not.toHaveBeenCalled();
        expect(mocks.dispatch).not.toHaveBeenCalled();
        expect(mocks.project).not.toHaveBeenCalled();
    });

    it('does not buy ambiguous mappings or spend when projection preflight fails', async () => {
        mocks.mapped.mockResolvedValueOnce({ mapped: {}, unmapped: [], ambiguous: ['alpha'] });
        await expect(enrichCandidates(siteUrl, options)).rejects.toThrow('Ambiguous');
        expect(mocks.known).not.toHaveBeenCalled();
        mocks.preflight.mockRejectedValueOnce(new Error('schema unavailable'));
        await expect(enrichCandidates(siteUrl, options)).rejects.toThrow('schema unavailable');
        expect(mocks.call).not.toHaveBeenCalled();
        expect(mocks.noWork).not.toHaveBeenCalled();
    });

    it.each([0, 1001, 1.5, NaN])('rejects unbounded limit %s before root or provider access', async limit => {
        await expect(enrichCandidates(siteUrl, { ...options, limit })).rejects.toThrow('1..1000');
        expect(mocks.request).not.toHaveBeenCalled();
        expect(mocks.call).not.toHaveBeenCalled();
    });

    it('limits sorted eligible terms and distinguishes measured zero, null, and absent rows', async () => {
        mocks.report.mockResolvedValue({ keywords: ['Z', 'Unknown', ' Missing ', ' A ', 'z', 'unmapped'].map(keyword => ({ keyword })) });
        mocks.mapped.mockResolvedValue({ mapped: { a: 'a-id', z: 'z-id', unknown: 'u-id', missing: 'm-id' }, unmapped: ['unmapped'], ambiguous: [] });
        mocks.known.mockResolvedValue([]);
        mocks.receipt.mockResolvedValue(response('[{"keyword":"a","search_volume":0},{"keyword":"unknown","search_volume":null}]'));
        const result = await enrichCandidates(siteUrl, { ...options, limit: 3 });
        expect(mocks.roots.get(operationId)?.task?.keywords).toEqual(['a', 'missing', 'unknown']);
        expect(mocks.roots.get(operationId)?.context).toMatchObject({ keywordIds: { a: 'a-id', missing: 'm-id', unknown: 'u-id' } });
        expect(result).toMatchObject({ enriched: 2, withVolume: 0, zeroVolume: ['a'], notReturned: ['missing'], unmappedTerms: ['unmapped'] });
        expect(result.volumes.map(fact => fact.searchVolume)).toEqual([0, null]);
    });

    it('retains charged receipt and stable id on projection failure, then repairs without another charge', async () => {
        mocks.project.mockRejectedValueOnce(new Error('projection transaction unavailable'));
        await expect(enrichCandidates(siteUrl, options)).rejects.toThrow(`charged private receipt retained under operationId ${operationId}`);
        expect(mocks.call).toHaveBeenCalledTimes(1);
        expect(mocks.dispatch).toHaveBeenCalledTimes(1);
        const result = await enrichCandidates(siteUrl, options);
        expect(result).toMatchObject({ replayed: true, operationId });
        expect(mocks.dispatch).toHaveBeenCalledTimes(1);
        expect(mocks.project).toHaveBeenCalledTimes(2);
    });
});

describe('fluent volume handlers', () => {
    it('does not call an incomplete all-unknown volume set a measured zero total',async()=>{
        mocks.receipt.mockResolvedValue(response('[{"keyword":"alpha","search_volume":null}]'));
        const out=JSON.parse((await keywordVolumeHandler({...options,keywords:['alpha','missing']})).content[0].text);
        expect(out.summary).toMatchObject({totalMonthlyVolume:null,knownMonthlyVolumeSubtotal:0,noData:1,notReturned:1});
        expect(out.zeroVolume).toEqual([]);
    });
    it('requires operation and both market names before invoking wrappers', async () => {
        await expect(keywordVolumeHandler({ keywords: ['alpha'] })).rejects.toThrow('operationId');
        await expect(keywordVolumeHandler({ keywords: ['alpha'], operationId, locationName: 'Canada' })).rejects.toThrow('languageName');
        await expect(keywordVolumeEnrichHandler({ siteUrl, operationId, languageName: 'English' })).rejects.toThrow('locationName');
        expect(mocks.call).not.toHaveBeenCalled();
        expect(mocks.request).not.toHaveBeenCalled();
    });

    it('forwards stable operation/market and emits readable exact cost and nullable facts', async () => {
        mocks.receipt.mockResolvedValue(response('[{"keyword":"alpha","search_volume":null,"low_top_of_page_bid":0.1234567890123456789}]'));
        const global = JSON.parse((await keywordVolumeHandler({ keywords: ['alpha', 'missing'], ...options })).content[0].text);
        expect(global).toMatchObject({ operationId, market, costUsdExact: '0.01234567890123456789', notReturned: ['missing'], keywords: [{ keyword: 'alpha', searchVolume: null, lowBidUsd: '0.1234567890123456789', monthly: null }] });
        expect(global.note).not.toMatch(/billed per call|costs the same/i);
        mocks.roots.clear();
        const native = JSON.parse((await keywordVolumeEnrichHandler({ siteUrl, ...options, limit: 1 })).content[0].text);
        expect(native).toMatchObject({ operationId, market, locationName: 'New Zealand', languageName: 'English', costUsdExact: '0.01234567890123456789', withVolume: 0, zeroVolume: [], volumes: [{ searchVolume: null }] });
        expect(mocks.roots.get(operationId)?.context.manifest?.callParameters).toMatchObject({ limit: 1 });
    });
});
