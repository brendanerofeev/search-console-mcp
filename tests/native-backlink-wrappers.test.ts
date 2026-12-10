import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseBacklinkSummary, parseDomainIntersection, parseReferringDomains } from '../src/dataforseo/typed-facts.js';

const h = vi.hoisted(() => ({
    call: vi.fn(), getProfile: vi.fn(), getSiteContext: vi.fn(), asSiteContext: vi.fn(),
    preflight: vi.fn(), project: vi.fn(), getRequest: vi.fn(), getReceipt: vi.fn(), noWork: vi.fn(),
}));
vi.mock('../src/dataforseo/client.js', () => ({ call: h.call }));
vi.mock('../src/store/profiles.js', () => ({ getProfile: h.getProfile }));
vi.mock('../src/dataforseo/native-facts.js', () => ({
    getSiteContext: h.getSiteContext, asSiteContext: h.asSiteContext,
    preflightProjection: h.preflight, projectProviderFacts: h.project,
}));
vi.mock('../src/dataforseo/receipts.js', () => ({
    getDataForSeoRequest: h.getRequest, getDataForSeoReceipt: h.getReceipt, recordNoWorkOperation: h.noWork,
    ProviderOperationBindingError: class extends Error { constructor() { super('Operation binding mismatch'); } },
}));
const { backlinkReport, linkGap, linkProspects } = await import('../src/dataforseo/backlinks.js');
const { backlinkReportHandler, linkGapHandler, linkProspectsHandler } = await import('../src/tools/fluent/backlinks.js');

const ROOT = '01234567-89ab-4cde-8fab-0123456789ab';
const SITE = 'sc-domain:example.com';
const SUMMARY = '/backlinks/summary/live';
const REFERRING = '/backlinks/referring_domains/live';
const GAP = '/backlinks/domain_intersection/live';
const OWNER = { siteId: '12345678-1234-4234-8234-123456789abc', siteUrl: SITE, domainId: 4, organisationId: 7, domain: 'example.com' };
type Request = { operationId: string; endpoint: string; task: Record<string, any> | null; context: any };
const requests = new Map<string, Request>();
const receipts = new Map<string, any>();
const facts = new Map<string, any>();
let feed: (ep: string, task: Record<string, any>) => any;
let cost: (target: string) => string;
const envelope = (row: unknown) => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [row] }] });
const clone = <T>(value: T): T => structuredClone(value);
const summary = (extra = {}) => envelope({ backlinks: 10, referring_domains: 4, ...extra });
const referring = (items: unknown[]) => envelope({ items, items_count: items.length });
const rd = (domain: string, extra = {}) => ({ domain, rank: 30, backlinks: 2, dofollow_backlinks: 1, backlinks_spam_score: 4, ...extra });
const stable = (value: any): string => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(stable)}]` : `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
function bind(request: Request) {
    const held = requests.get(request.operationId);
    if (held && stable(held) !== stable(request)) throw new Error('Operation binding mismatch');
    if (!held) requests.set(request.operationId, clone(request));
    return Boolean(held);
}
function expectedChild(endpoint: string, target: string) {
    const b = createHash('sha256').update(JSON.stringify([ROOT, endpoint, target])).digest().subarray(0, 16);
    b[6] = (b[6] & 15) | 128; b[8] = (b[8] & 63) | 128;
    const s = b.toString('hex');
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

beforeEach(() => {
    Object.values(h).forEach(mock => mock.mockReset());
    requests.clear(); receipts.clear(); facts.clear();
    feed = ep => ep === SUMMARY ? summary() : ep === GAP ? envelope({ items: [], items_count: 0 }) : referring([]);
    cost = () => '0.1';
    h.getProfile.mockResolvedValue({ competitors: [] });
    h.getSiteContext.mockResolvedValue(clone(OWNER));
    h.asSiteContext.mockImplementation((owner, extra) => ({ kind: 'site', siteId: owner.siteId, siteUrl: owner.siteUrl, domainId: owner.domainId, organisationId: owner.organisationId, ...extra }));
    h.getRequest.mockImplementation(async id => clone(requests.get(id) ?? null));
    h.getReceipt.mockImplementation(async id => receipts.get(id) ?? null);
    h.preflight.mockResolvedValue(undefined);
    h.call.mockImplementation(async (endpoint, task, opts) => {
        const replayed = bind({ operationId: opts.operationId, endpoint, task, context: opts.context });
        if (!replayed) receipts.set(opts.operationId, { envelope: feed(endpoint, task), costUsdExact: cost(task.target) });
        return { operationId: opts.operationId, replayed, costUsdExact: receipts.get(opts.operationId).costUsdExact };
    });
    h.noWork.mockImplementation(async input => {
        const replayed = bind({ ...input, task: null });
        return { operationId: input.operationId, replayed, receipt: { status: 'not-dispatched' }, envelope: null, responseBody: null };
    });
    h.project.mockImplementation(async id => {
        const request = requests.get(id)!;
        const raw = receipts.get(id).envelope;
        const parsed = request.endpoint === SUMMARY ? parseBacklinkSummary(raw, request.task!.target) : request.endpoint === REFERRING ? parseReferringDomains(raw, request.task!.target) : parseDomainIntersection(raw);
        facts.set(id, parsed);
        return { operationId: id, rows: 1, replayed: false };
    });
});

describe('native backlink operation binding', () => {
    it('requires a stable UUID before any reads, including no-work calls and tools', async () => {
        await expect(backlinkReport(SITE)).rejects.toThrow(/stable UUID operationId/);
        await expect(linkGap(SITE, [], 40, { operationId: 'bad' })).rejects.toThrow(/stable UUID/);
        await expect(linkProspects(SITE, [])).rejects.toThrow(/operationId/);
        for (const handler of [backlinkReportHandler, linkGapHandler, linkProspectsHandler]) {
            await expect(handler({ siteUrl: SITE } as any)).rejects.toThrow(/operationId/);
        }
        for (const mock of Object.values(h)) expect(mock).not.toHaveBeenCalled();
    });

    it('anchors report on exact root, canonicalizes/sorts all targets, and carries the full manifest on every deterministic child', async () => {
        h.getProfile.mockResolvedValue({ competitors: ['https://www.z.com/path', 'a.com', 'example.com'] });
        const result = await backlinkReport(SITE, ['https://A.com/', 'www.b.com'], { operationId: ROOT });
        const calls = h.call.mock.calls;
        expect(calls.map(([ep, task, opts]) => [ep, task.target, opts.operationId])).toEqual([
            [SUMMARY, 'example.com', ROOT], [SUMMARY, 'a.com', expectedChild(SUMMARY, 'a.com')],
            [SUMMARY, 'b.com', expectedChild(SUMMARY, 'b.com')], [SUMMARY, 'z.com', expectedChild(SUMMARY, 'z.com')],
        ]);
        const manifest = calls[0][2].context.manifest;
        expect(manifest).toMatchObject({ tool: 'backlink_report', version: 1, callParameters: { siteUrl: SITE, competitors: ['https://A.com/', 'www.b.com'], options: {} }, eligibility: { owner: OWNER, competitors: ['a.com', 'b.com', 'z.com'], targets: ['a.com', 'b.com', 'example.com', 'z.com'], options: {} } });
        for (const [, , opts] of calls) {
            expect(opts.context.manifest).toEqual(manifest);
            expect(opts.context.siteId).toBe(OWNER.siteId);
        }
        expect(result.childOperationIds).toEqual(calls.slice(1).map(c => c[2].operationId));
        expect(h.project).toHaveBeenCalledTimes(4);
        expect(facts.size).toBe(4);
        expect(h.getRequest.mock.invocationCallOrder[0]).toBeLessThan(h.getProfile.mock.invocationCallOrder[0]);
        expect(h.preflight.mock.invocationCallOrder[0]).toBeLessThan(h.call.mock.invocationCallOrder[0]);
    });

    it('passes the literal caller root UUID to the first call, including uppercase UUIDs', async () => {
        await backlinkReport(SITE, ['a.com'], { operationId: ROOT.toUpperCase() });
        expect(h.getRequest).toHaveBeenCalledWith(ROOT.toUpperCase());
        expect(h.call.mock.calls[0][2].operationId).toBe(ROOT.toUpperCase());
        expect(h.call.mock.calls[1][2].operationId).toBe(expectedChild(SUMMARY, 'a.com'));
    });

    it('replays original owner and targets without reloading profile, and derives the same child labels', async () => {
        h.getProfile.mockResolvedValue({ competitors: ['b.com', 'a.com'] });
        const first = await backlinkReport(SITE, [], { operationId: ROOT });
        h.call.mockClear(); h.getSiteContext.mockClear(); h.getProfile.mockClear();
        h.getProfile.mockResolvedValue({ competitors: ['new.com'] });
        h.getSiteContext.mockResolvedValue({ ...OWNER, domain: 'changed.com', siteId: 'another-owner' });
        const second = await backlinkReport(SITE, [], { operationId: ROOT });
        expect(second).toEqual(first);
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.getSiteContext).not.toHaveBeenCalled();
        expect(h.call.mock.calls.map(c => c[1].target)).toEqual(['example.com', 'a.com', 'b.com']);
        expect(h.call.mock.calls[0][2].operationId).toBe(ROOT);
    });

    it.each(['site', 'competitors'] as const)('binds changed report %s at the original anchor before any new child', async change => {
        await backlinkReport(SITE, ['a.com'], { operationId: ROOT });
        h.call.mockClear(); h.project.mockClear(); h.getProfile.mockClear(); h.getSiteContext.mockClear();
        await expect(backlinkReport(change === 'site' ? 'sc-domain:new.com' : SITE, change === 'competitors' ? ['b.com'] : ['a.com'], { operationId: ROOT })).rejects.toThrow(/binding/);
        expect(h.call).toHaveBeenCalledTimes(1);
        expect(h.call.mock.calls[0][1].target).toBe('example.com');
        expect(h.call.mock.calls[0][2].operationId).toBe(ROOT);
        expect(h.project).not.toHaveBeenCalled();
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.getSiteContext).not.toHaveBeenCalled();
    });

    it('rejects promoting a child receipt to a new high-level root before any further calls',async()=>{
        const first=await backlinkReport(SITE,['a.com'],{operationId:ROOT});
        const child=first.childOperationIds[0];const prior=h.call.mock.calls.length;
        await expect(backlinkReport(SITE,['a.com'],{operationId:child})).rejects.toThrow('binding');
        expect(h.call).toHaveBeenCalledTimes(prior);
    });
    it('anchors changed prospect options and competitors before dispatching any new child', async () => {
        await linkProspects(SITE, ['a.com'], { operationId: ROOT });
        for (const changed of [{ perCompetitor: 8 }, { limit: 8 }, { maxSpamScore: 8 }]) {
            h.call.mockClear();
            await expect(linkProspects(SITE, ['a.com'], { operationId: ROOT, ...changed })).rejects.toThrow(/binding/);
            expect(h.call).toHaveBeenCalledTimes(1);
            expect(h.call.mock.calls[0][1]).toMatchObject({ target: 'example.com', limit: 200 });
            expect(h.call.mock.calls[0][2].operationId).toBe(ROOT);
        }
        h.call.mockClear();
        await expect(linkProspects(SITE, ['a.com', 'new.com'], { operationId: ROOT })).rejects.toThrow(/binding/);
        expect(h.call).toHaveBeenCalledTimes(1);
    });

    it('uses the single stored intersection root to reject changed limits or competitors', async () => {
        await linkGap(SITE, ['a.com'], 40, { operationId: ROOT });
        for (const [comps, limit] of [[['b.com'], 40], [['a.com'], 41]] as Array<[string[], number]>) {
            h.call.mockClear();
            await expect(linkGap(SITE, comps, limit, { operationId: ROOT })).rejects.toThrow(/binding/);
            expect(h.call).toHaveBeenCalledTimes(1);
            expect(h.call.mock.calls[0]).toMatchObject([GAP, { targets: { '1': 'a.com' }, limit: 40 }, { operationId: ROOT }]);
        }
    });

    it.each(['gap', 'prospects'] as const)('records durable %s no-work with no provider task/charge and reuses original eligibility', async tool => {
        const invoke = (comps: string[] = []) => tool === 'gap' ? linkGap(SITE, comps, 40, { operationId: ROOT }) : linkProspects(SITE, comps, { operationId: ROOT });
        const first = await invoke();
        const original = clone(h.noWork.mock.calls[0][0]);
        expect(first.costUsdExact).toBeNull();
        expect(first).toMatchObject({status:'not-dispatched',chargeState:'not-dispatched'});
        expect(first.childOperationIds).toEqual([]);
        expect(requests.get(ROOT)?.task).toBeNull();
        expect(receipts.size).toBe(0);
        expect(h.call).not.toHaveBeenCalled();
        expect(h.project).not.toHaveBeenCalled();
        h.getProfile.mockClear(); h.getSiteContext.mockClear();
        h.getProfile.mockResolvedValue({ competitors: ['new.com'] });
        expect(await invoke()).toEqual(first);
        expect(h.noWork.mock.calls[1][0]).toEqual(original);
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.getSiteContext).not.toHaveBeenCalled();
        await expect(invoke(['new.com'])).rejects.toThrow(/binding/);
        expect(h.call).not.toHaveBeenCalled();
    });

    it('binds changed no-work options locally with the original eligibility and no paid request', async () => {
        await linkProspects(SITE, [], { operationId: ROOT });
        h.getProfile.mockClear();
        h.getProfile.mockResolvedValue({ competitors: ['new.com'] });
        await expect(linkProspects(SITE, [], { operationId: ROOT, limit: 12 })).rejects.toThrow(/binding/);
        expect(h.noWork).toHaveBeenCalledTimes(2);
        expect(h.noWork.mock.calls[1][0].context.manifest.eligibility).toEqual(h.noWork.mock.calls[0][0].context.manifest.eligibility);
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.call).not.toHaveBeenCalled();
    });

    it.each(['gap', 'prospects'] as const)('uses profile fallback for %s, but not profile changes on replay', async tool => {
        h.getProfile.mockResolvedValue({ competitors: ['b.com', 'a.com', 'example.com', 'www.a.com'] });
        const invoke = () => tool === 'gap' ? linkGap(SITE, [], 40, { operationId: ROOT }) : linkProspects(SITE, [], { operationId: ROOT });
        const first = await invoke();
        const calls = clone(h.call.mock.calls);
        h.call.mockClear(); h.getProfile.mockClear(); h.getSiteContext.mockClear();
        h.getProfile.mockResolvedValue({ competitors: ['new.com'] });
        expect(await invoke()).toEqual(first);
        expect(h.call.mock.calls).toEqual(calls);
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.getSiteContext).not.toHaveBeenCalled();
    });

    it.each(['gap', 'prospects'] as const)('supplied nonempty %s competitors replace profile and remove own domain', async tool => {
        h.getProfile.mockResolvedValue({ competitors: ['unused.com'] });
        if (tool === 'gap') await linkGap(SITE, ['www.b.com', 'a.com', SITE, 'b.com'], 40, { operationId: ROOT });
        else await linkProspects(SITE, ['www.b.com', 'a.com', SITE, 'b.com'], { operationId: ROOT });
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.call.mock.calls[0][2].context.manifest.eligibility.competitors).toEqual(['a.com', 'b.com']);
    });

    it('keeps exact decimal accounting across summary children without float addition', async () => {
        cost = target => target === 'example.com' ? '0.100000000000000001' : target === 'a.com' ? '2e-18' : '0.2';
        const result = await backlinkReport(SITE, ['a.com', 'b.com'], { operationId: ROOT });
        expect(result.costUsdExact).toBe('0.300000000000000003');
    });

    it('retains a charged root receipt and stops immediately when projection fails; retry reuses the same anchor', async () => {
        h.project.mockRejectedValueOnce(new Error('projection unavailable'));
        await expect(backlinkReport(SITE, ['a.com', 'b.com'], { operationId: ROOT })).rejects.toThrow(/projection unavailable/);
        expect(h.call).toHaveBeenCalledTimes(1);
        expect(receipts.has(ROOT)).toBe(true);
        expect(requests.size).toBe(1);
        expect(h.getReceipt).not.toHaveBeenCalled();
        h.call.mockClear();
        await backlinkReport(SITE, ['a.com', 'b.com'], { operationId: ROOT });
        expect(h.call.mock.calls[0][2].operationId).toBe(ROOT);
        expect(receipts.size).toBe(3);
    });

    it('stops before later children on a child projection failure', async () => {
        const project = h.project.getMockImplementation()!;
        h.project.mockImplementation(async id => {
            if (id === expectedChild(REFERRING, 'a.com')) throw new Error('child projection failed');
            return project(id);
        });
        await expect(linkProspects(SITE, ['a.com', 'b.com'], { operationId: ROOT })).rejects.toThrow(/child projection failed/);
        expect(h.call.mock.calls.map(c => c[1].target)).toEqual(['example.com', 'a.com']);
        expect(receipts.has(expectedChild(REFERRING, 'a.com'))).toBe(true);
        expect(receipts.has(expectedChild(REFERRING, 'b.com'))).toBe(false);
    });

    it('does not dispatch if projection preflight or existing-owner lookup fails', async () => {
        h.getSiteContext.mockRejectedValueOnce(new Error('unknown site'));
        await expect(backlinkReport(SITE, [], { operationId: ROOT })).rejects.toThrow(/unknown site/);
        h.preflight.mockRejectedValueOnce(new Error('schema unavailable'));
        await expect(backlinkReport(SITE, [], { operationId: ROOT })).rejects.toThrow(/schema unavailable/);
        expect(h.call).not.toHaveBeenCalled();
        expect(h.noWork).not.toHaveBeenCalled();
    });
});

describe('strict backlink facts and bounded feeds', () => {
    it('preserves nullable summary fields and only compares fully known referring-main-domain counts', async () => {
        const unknown = await backlinkReport(SITE, ['a.com'], { operationId: ROOT });
        expect(unknown.site).toMatchObject({ rank: null, brokenBacklinks: null, referringMainDomains: null, spamScore: null });
        expect(unknown.domainGap).toBeNull();
        requests.clear(); receipts.clear();
        feed = (_ep, task) => summary({ referring_main_domains: task.target === 'example.com' ? 2 : 5 });
        const known = await backlinkReport(SITE, ['a.com'], { operationId: ROOT });
        expect(known.domainGap).toBe(-3);
        expect(known.verdict).not.toMatch(/on-page|cause|price|closable/);
    });

    it('never maps malformed summary fields to zero and stops before children', async () => {
        feed = () => envelope({ referring_domains: 2 });
        await expect(backlinkReport(SITE, ['a.com'], { operationId: ROOT })).rejects.toThrow(/backlinks/);
        expect(h.call).toHaveBeenCalledTimes(1);
        expect(receipts.has(ROOT)).toBe(true);
    });

    it('uses actual domain_intersection entries, preserves unknown totals, and certifies explicit null empty items', async () => {
        feed = () => envelope({ items: [{ domain: 'wrong.com', intersections: { wrong: {} }, domain_intersection: { '1': { target: 'source.com', rank: 10 }, '2': { target: 'source.com', rank: 20 } } }] });
        const result = await linkGap(SITE, ['a.com', 'b.com'], 40, { operationId: ROOT });
        expect(result.total).toBeNull();
        expect(result.domains).toEqual([{ domain: 'source.com', rank: 10, competitorsLinked: 2, backlinks: null, spamScore: null }]);
        expect(h.call.mock.calls[0][2].operationId).toBe(ROOT);
        expect(result.childOperationIds).toEqual([]);
        requests.clear(); receipts.clear();
        feed = () => envelope({ total_count: 0, items: null, items_count: 0 });
        expect(await linkGap(SITE, ['a.com'], 40, { operationId: ROOT })).toMatchObject({ total: 0, domains: [] });
        expect(() => parseDomainIntersection(envelope({ items: null }))).toThrow(/items/);
        expect(() => parseDomainIntersection(envelope({ items: [{ domain: 'legacy.com', intersections: {} }] }))).toThrow(/domain_intersection/);
    });

    it('unions feeds minus own, merges nullable counts safely, reports unknown spam, and keeps dates unchanged', async () => {
        feed = (_ep, task) => referring(task.target === 'example.com' ? [rd('already.com')] : task.target === 'a.com' ? [
            rd('already.com'), rd('example.com'), rd('b.com'),
            rd('merged.com', { backlinks: 3, dofollow_backlinks: 2, first_seen: '2024-01-02 03:04:05+01:00' }),
            rd('partial.com'), rd('unknown-spam.com', { backlinks_spam_score: null }),
            rd('unknown-rank.com', { rank: null }), rd('high-spam.com', { backlinks_spam_score: 90 }),
        ] : [
            rd('merged.com', { backlinks: 4, dofollow_backlinks: 3 }),
            rd('partial.com', { backlinks: null, dofollow_backlinks: null }),
            rd('unknown-spam.com', { backlinks_spam_score: 1 }),
        ]);
        const result = await linkProspects(SITE, ['b.com', 'a.com'], { operationId: ROOT });
        expect(h.call.mock.calls.map(c => c[1].target)).toEqual(['example.com', 'a.com', 'b.com']);
        const manifest = h.call.mock.calls[0][2].context.manifest;
        for (const [, , opts] of h.call.mock.calls) expect(opts.context.manifest).toEqual(manifest);
        expect(result.prospects.map(d => d.domain)).toEqual(['merged.com', 'partial.com', 'unknown-rank.com']);
        expect(result.prospects[0]).toMatchObject({ backlinks: 7, dofollowBacklinks: 5, linksTo: ['a.com', 'b.com'], competitorsLinked: 2, firstSeen: '2024-01-02 03:04:05+01:00' });
        expect(result.prospects[1]).toMatchObject({ backlinks: null, dofollowBacklinks: null });
        expect(result.unknownSpamDomains).toEqual(['unknown-spam.com']);
        expect(result.excludedUnknownSpam).toBe(1);
        expect(result.totalCandidates).toBe(5);
        expect(facts.get(expectedChild(REFERRING, 'a.com'))[0].target).toBe('a.com');
        expect(facts.get(ROOT)[0].target).toBe('example.com');
    });

    it('rejects malformed referring-domain feeds rather than treating them as empty', async () => {
        feed = () => envelope({});
        await expect(linkProspects(SITE, ['a.com'], { operationId: ROOT })).rejects.toThrow(/items/);
        expect(h.call).toHaveBeenCalledTimes(1);
        expect(() => parseReferringDomains(referring([rd('source.com', { dofollow_backlinks: 2, dofollow: 3 })]), 'a.com')).toThrow(/conflicting/);
    });

    it.each([
        { perCompetitor: 0 }, { perCompetitor: 1001 }, { perCompetitor: 1.5 },
        { limit: 0 }, { limit: 1001 }, { maxSpamScore: -1 }, { maxSpamScore: 101 },
    ])('rejects invalid prospect bounds %j without any reads', async opts => {
        await expect(linkProspects(SITE, ['a.com'], { operationId: ROOT, ...opts })).rejects.toThrow(/must be an integer/);
        expect(h.getRequest).not.toHaveBeenCalled();
        expect(h.call).not.toHaveBeenCalled();
    });

    it('rejects more than 20 unique canonical competitors instead of truncating', async () => {
        const competitors = Array.from({ length: 21 }, (_, i) => `rival${i}.com`);
        for (const invoke of [() => backlinkReport(SITE, competitors, { operationId: ROOT }), () => linkGap(SITE, competitors, 40, { operationId: ROOT }), () => linkProspects(SITE, competitors, { operationId: ROOT })]) {
            await expect(invoke()).rejects.toThrow(/At most 20/);
        }
        expect(h.call).not.toHaveBeenCalled();
        await expect(linkGap(SITE, ['a.com'], 1001, { operationId: ROOT })).rejects.toThrow(/limit/);
    });

    it('tool handlers forward raw competitors/defaults, options and root id without profile pre-resolution', async () => {
        await backlinkReportHandler({ siteUrl: SITE, operationId: ROOT, competitors: ['https://www.a.com/'] });
        expect(h.call.mock.calls[0][2].context.manifest.callParameters.competitors).toEqual(['https://www.a.com/']);
        requests.clear(); receipts.clear(); h.getProfile.mockClear();
        await linkGapHandler({ siteUrl: SITE, operationId: ROOT, competitors: ['a.com'], limit: 12 });
        expect(h.getProfile).not.toHaveBeenCalled();
        expect(h.call.mock.calls.at(-1)![2].context.manifest.callParameters).toEqual({ siteUrl: SITE, competitors: ['a.com'], options: { limit: 12 } });
        requests.clear(); receipts.clear(); h.call.mockClear();
        await linkProspectsHandler({ siteUrl: SITE, operationId: ROOT, competitors: ['a.com'], perCompetitor: 8, limit: 6, maxSpamScore: 5 });
        expect(h.call.mock.calls[0][1].limit).toBe(8);
        expect(h.call.mock.calls[0][2].context.manifest.callParameters.options).toEqual({ perCompetitor: 8, limit: 6, maxSpamScore: 5 });
        requests.clear(); receipts.clear();
        await linkGapHandler({ siteUrl: SITE, operationId: ROOT });
        expect(h.noWork.mock.calls.at(-1)![0].context.manifest.callParameters.competitors).toEqual([]);
    });
});
