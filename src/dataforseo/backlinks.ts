/** Backlink ingress: immutable provider receipts and canonical native facts only. */
import { createHash } from 'node:crypto';
import { call } from './client.js';
import { getProfile } from '../store/profiles.js';
import { asSiteContext, getSiteContext, preflightProjection, projectProviderFacts, type SiteOwner, type ProjectionKind } from './native-facts.js';
import { getDataForSeoRequest, getDataForSeoReceipt, recordNoWorkOperation, ProviderOperationBindingError, type ProviderContext } from './receipts.js';
import { decimalUsd, type Json } from './receipt-format.js';
import { parseBacklinkSummary, parseReferringDomains, parseDomainIntersection, type BacklinkSummaryFacts, type ReferringDomainFacts, type IntersectionFacts } from './typed-facts.js';

const SUMMARY = '/backlinks/summary/live';
const REFERRING = '/backlinks/referring_domains/live';
const INTERSECTION = '/backlinks/domain_intersection/live';
type Tool = 'backlink_report' | 'link_gap' | 'link_prospects';
type Options = Record<string, number>;
type Manifest = {
    tool: Tool; version: 1; rootOperationId: string;
    callParameters: { siteUrl: string; competitors: string[]; options: Record<string, Json> };
    eligibility: { owner: SiteOwner; host: string; competitors: string[]; targets: string[]; configuredCompetitors: string[]; options: Options };
};
type OperationOptions = { operationId?: string };
export type LinkProfile = BacklinkSummaryFacts & { isCompetitor: boolean };
export type GapDomain = IntersectionFacts;
export type ReferringDomain = ReferringDomainFacts & { linksTo: string[] };
export type LinkProspect = ReferringDomain & { competitorsLinked: number };
type Accounting = { operationId: string; childOperationIds: string[]; costUsdExact: string | null; cost: number; status:'succeeded'|'not-dispatched';chargeState:'reported'|'not-dispatched';costWarnings:Array<{operationId:string;issue:string}> }; 
export interface BacklinkReport extends Accounting {
    siteUrl: string; site: LinkProfile; competitors: LinkProfile[];
    domainGap: number | null; verdict: string; notes: string[];
}

function operationId(value: string | undefined): string {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
        throw new Error('A caller-supplied stable UUID operationId is required before any reads or provider calls');
    return value;
}
function bounded(value: number, name: string, min: number, max: number): number {
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer in ${min}..${max}`);
    return value;
}
function hostOf(value: string): string {
    const source = value.trim().replace(/^sc-domain:/i, '');
    let host: string;
    try { host = new URL(/^https?:\/\//i.test(source) ? source : `https://${source}`).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, ''); }
    catch { throw new Error(`Invalid backlink domain: ${value}`); }
    if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) throw new Error(`Invalid backlink domain: ${value}`);
    return host;
}
function domains(values: string[], host: string): string[] {
    const result = [...new Set(values.map(hostOf))].filter(d => d !== host).sort();
    if (result.length > 20) throw new Error('At most 20 competitors are supported; no targets were truncated');
    return result;
}
function childId(root: string, endpoint: string, target: string): string {
    const bytes = createHash('sha256').update(JSON.stringify([root.toLowerCase(), endpoint, target])).digest().subarray(0, 16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x80;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const h = bytes.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function addUsd(a: string, b: string): string {
    const [ai, af = ''] = decimalUsd(a).split('.'), [bi, bf = ''] = decimalUsd(b).split('.');
    const scale = Math.max(af.length, bf.length);
    const sum = BigInt(ai + af.padEnd(scale, '0')) + BigInt(bi + bf.padEnd(scale, '0'));
    const digits = sum.toString().padStart(scale + 1, '0');
    return decimalUsd(scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
}
function summaryTask(target: string) { return { target, internal_list_limit: 1, backlinks_status_type: 'live' }; }
function referringTask(target: string, limit: number) {
    return { target, limit, order_by: ['rank,desc'], backlinks_status_type: 'live', filters: [['backlinks', '>', 0]] };
}
function gapTask(host: string, competitors: string[], limit: number) {
    return { targets: Object.fromEntries(competitors.map((c, i) => [String(i + 1), c])), exclude_targets: [host], limit, order_by: ['1.rank,desc'], backlinks_status_type: 'live' };
}

async function prepare(tool: Tool, siteUrl: string, requested: string[], id: string, requestedOptions: Record<string, Json>, options: Options) {
    // This lookup MUST precede profile/owner reads and all dynamic target derivation.
    const stored = await getDataForSeoRequest(id);
    const callParameters = { siteUrl, competitors: [...requested], options: requestedOptions };
    let manifest: Manifest;
    let context: ProviderContext;
    let endpoint: string;
    let task: Record<string, unknown> | null;
    if (stored) {
        const original = stored.context.manifest as Manifest | undefined;
        if (original?.rootOperationId !== id.toLowerCase() || !original?.eligibility?.owner || !Array.isArray(original.eligibility.competitors)) throw new ProviderOperationBindingError(id);
        manifest = { ...original, tool, version: 1, callParameters };
        context = { ...stored.context, manifest };
        endpoint = stored.endpoint;
        task = stored.task;
    } else {
        const owner = await getSiteContext(siteUrl);
        const host = hostOf(owner.domain);
        const configuredCompetitors = tool === 'backlink_report' || !requested.length ? [...((await getProfile(siteUrl))?.competitors ?? [])] : [];
        const competitors = domains(tool === 'backlink_report' ? [...configuredCompetitors, ...requested] : requested.length ? requested : configuredCompetitors, host);
        manifest = { tool, version: 1, rootOperationId: id.toLowerCase(), callParameters, eligibility: { owner, host, competitors, targets: [...new Set([host, ...competitors])].sort(), configuredCompetitors, options } };
        context = asSiteContext(owner, { manifest });
        endpoint = tool === 'backlink_report' ? SUMMARY : tool === 'link_gap' ? INTERSECTION : REFERRING;
        task = tool !== 'backlink_report' && !competitors.length ? null : tool === 'backlink_report' ? summaryTask(host) : tool === 'link_gap' ? gapTask(host, competitors, options.limit) : referringTask(host, options.perCompetitor);
    }
    const accounting: Accounting = { operationId: id, childOperationIds: [], costUsdExact: null, cost: 0,status:'not-dispatched',chargeState:'not-dispatched',costWarnings:[] }; 
    const run = async (op: string, ep: string, body: Record<string, unknown>) => {
        const answer = await call(ep, body, { operationId: op, context });
        try { await projectProviderFacts(op); }
        catch(error) {
            throw Object.assign(new Error(`Native backlink projection failed; charged private receipt retained under operationId ${op} (root ${id}). Recover the same operation without redispatch. ${error instanceof Error ? error.message : String(error)}`),{operationId:op,rootOperationId:id,retryable:false});
        }
        const receipt = await getDataForSeoReceipt(op);
        if (!receipt?.envelope) throw new Error(`Missing immutable provider envelope for operationId ${op}; no retry was sent`);
        accounting.costUsdExact = addUsd(accounting.costUsdExact??'0', answer.costUsdExact);
        accounting.status='succeeded';accounting.chargeState='reported';
        if(receipt.receipt?.costEvidence?.issue)accounting.costWarnings.push({operationId:op,issue:receipt.receipt.costEvidence.issue});
        accounting.cost = Number(accounting.costUsdExact); // Display only, never accounting input.
        return receipt.envelope;
    };
    const root = async () => {
        if (task === null) {
            await recordNoWorkOperation({ operationId: id, endpoint, context });
            return null;
        }
        const kind: ProjectionKind = endpoint === SUMMARY ? 'backlink-summary' : endpoint === REFERRING ? 'referring-domains' : 'domain-intersection';
        await preflightProjection(context, kind);
        // Replays bind the SAME stored anchor with incoming callParameters first.
        return run(id, endpoint, task);
    };
    const child = async (ep: string, target: string, body: Record<string, unknown>) => {
        const op = childId(id, ep, target);
        accounting.childOperationIds.push(op);
        return run(op, ep, body);
    };
    return { manifest, accounting, root, child };
}

export async function backlinkReport(siteUrl: string, extraCompetitors: string[] = [], opts: OperationOptions = {}): Promise<BacklinkReport> {
    const id = operationId(opts.operationId);
    const op = await prepare('backlink_report', siteUrl, extraCompetitors, id, {}, {});
    const { host, competitors } = op.manifest.eligibility;
    const site: LinkProfile = { ...parseBacklinkSummary(await op.root(), host), isCompetitor: false };
    const comps: LinkProfile[] = [];
    for (const target of competitors) comps.push({ ...parseBacklinkSummary(await op.child(SUMMARY, target, summaryTask(target)), target), isCompetitor: true });
    const known = site.referringMainDomains !== null && comps.length > 0 && comps.every(c => c.referringMainDomains !== null);
    const strongest = known ? Math.max(...comps.map(c => c.referringMainDomains!)) : null;
    const domainGap = strongest === null ? null : site.referringMainDomains! - strongest;
    const verdict = domainGap === null ? 'No complete referring-main-domain comparison is available.' : `Referring-main-domain difference against the largest competitor count: ${domainGap} (${site.referringMainDomains} vs ${strongest}).`;
    return { siteUrl, site, competitors: comps, domainGap, verdict, notes: ['Counts describe the returned provider snapshot; they do not establish ranking causes or outreach prices.'], ...op.accounting };
}

export async function linkGap(siteUrl: string, competitors: string[], limit = 40, opts: OperationOptions = {}): Promise<{ siteUrl: string; total: number | null; domains: GapDomain[]; note: string } & Accounting> {
    const id = operationId(opts.operationId);
    bounded(limit, 'limit', 1, 1000);
    const op = await prepare('link_gap', siteUrl, competitors, id, { limit }, { limit });
    const envelope = await op.root();
    const facts = envelope === null ? { total: null, items: [] } : parseDomainIntersection(envelope);
    return { siteUrl, total: facts.total, domains: facts.items, note: envelope === null ? 'No competitors supplied or recorded in the original snapshot; nothing was charged.' : 'Returned domains link to the requested competitor intersection and exclude the site target; results are limited to the provider snapshot.', ...op.accounting };
}

function sumKnown(a: number | null, b: number | null): number | null {
    if (a === null || b === null) return null;
    const sum = a + b;
    if (!Number.isSafeInteger(sum)) throw new Error('Merged backlink count exceeds safe integer range');
    return sum;
}
function maxKnown(a: number | null, b: number | null): number | null { return a === null || b === null ? null : Math.max(a, b); }
export async function linkProspects(siteUrl: string, competitors: string[], opts: OperationOptions & { perCompetitor?: number; limit?: number; maxSpamScore?: number } = {}): Promise<{
    siteUrl: string; ourDomains: number | null; competitorsScanned: string[]; totalCandidates: number | null;
    prospects: LinkProspect[]; unknownSpamDomains: string[]; excludedUnknownSpam: number; note: string;
} & Accounting> {
    const id = operationId(opts.operationId);
    const perCompetitor = bounded(opts.perCompetitor ?? 200, 'perCompetitor', 1, 1000);
    const limit = bounded(opts.limit ?? 60, 'limit', 1, 1000);
    const maxSpamScore = bounded(opts.maxSpamScore ?? 30, 'maxSpamScore', 0, 100);
    const op = await prepare('link_prospects', siteUrl, competitors, id, { perCompetitor: opts.perCompetitor ?? null, limit: opts.limit ?? null, maxSpamScore: opts.maxSpamScore ?? null }, { perCompetitor, limit, maxSpamScore });
    const snapshot = op.manifest.eligibility;
    const root = await op.root();
    const ours = new Set(root === null ? [] : parseReferringDomains(root, snapshot.host).map(d => d.domain));
    const merged = new Map<string, LinkProspect>();
    if (root !== null) for (const target of snapshot.competitors) {
        const rows = parseReferringDomains(await op.child(REFERRING, target, referringTask(target, snapshot.options.perCompetitor)), target);
        for (const row of rows) {
            if (ours.has(row.domain) || snapshot.targets.includes(row.domain)) continue;
            const existing = merged.get(row.domain);
            if (!existing) merged.set(row.domain, { ...row, linksTo: [target], competitorsLinked: 1 });
            else {
                existing.linksTo.push(target);
                existing.competitorsLinked = existing.linksTo.length;
                existing.backlinks = sumKnown(existing.backlinks, row.backlinks);
                existing.dofollowBacklinks = sumKnown(existing.dofollowBacklinks, row.dofollowBacklinks);
                existing.rank = existing.rank === null ? row.rank : row.rank === null ? existing.rank : Math.max(existing.rank, row.rank);
                existing.spamScore = maxKnown(existing.spamScore, row.spamScore);
                // Keep source date strings intact (no Date conversion).
                if (row.firstSeen !== null && (existing.firstSeen === null || row.firstSeen < existing.firstSeen)) existing.firstSeen = row.firstSeen;
                if (row.lastSeen !== null && (existing.lastSeen === null || row.lastSeen > existing.lastSeen)) existing.lastSeen = row.lastSeen;
            }
        }
    }
    const unknownSpamDomains = [...merged.values()].filter(d => d.spamScore === null).map(d => d.domain).sort();
    const prospects = [...merged.values()].filter(d => d.spamScore !== null && d.spamScore <= snapshot.options.maxSpamScore);
    prospects.sort((a, b) => b.competitorsLinked - a.competitorsLinked || (a.rank === null ? b.rank === null ? 0 : 1 : b.rank === null ? -1 : b.rank - a.rank) || a.domain.localeCompare(b.domain));
    return { siteUrl, ourDomains: root===null?null:ours.size, competitorsScanned: root === null ? [] : snapshot.competitors, totalCandidates: root===null?null:merged.size, prospects: prospects.slice(0, snapshot.options.limit), unknownSpamDomains, excludedUnknownSpam: unknownSpamDomains.length, note: root === null ? 'No competitors supplied or recorded in the original snapshot; nothing was charged.' : 'Union of the sampled competitor feeds minus the sampled site feed. Unknown spam scores are excluded; absence from a limited feed does not prove absence of links.', ...op.accounting };
}
