/** Receipt-backed Google Ads volume; only explicitly mapped enrichment projects native facts. */
import { call } from './client.js';
import {
    getDataForSeoReceipt, getDataForSeoRequest, recordNoWorkOperation,
    type ProviderContext,
} from './receipts.js';
import { decimalUsd } from './receipt-format.js';
import { parseKeywordVolumes, type KeywordVolumeFacts } from './typed-facts.js';
import {
    providerMarket, getSiteContext, asSiteContext, getMappedKeywords,
    knownVolumeKeywords, preflightProjection, projectProviderFacts,
} from './native-facts.js';
import { buildKeywordReport } from '../seo/aggregate.js';

const ENDPOINT = '/keywords_data/google_ads/search_volume/live';
type VolumeOptions = { operationId?: string; locationName?: string; languageName?: string };
export interface KeywordVolume extends KeywordVolumeFacts {
    competition: string | null;
    /** Compatibility displays only; exact money remains in lowBidUsd/highBidUsd. */
    lowBid: number | null;
    highBid: number | null;
}

function requiredOptions<T extends VolumeOptions>(opts: T): asserts opts is T & {
    operationId: string; locationName: string; languageName: string;
} {
    if (typeof opts.operationId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(opts.operationId)) {
        throw new Error('Caller-supplied stable UUID operationId is required before any provider call');
    }
    for (const name of ['locationName', 'languageName'] as const) {
        if (typeof opts[name] !== 'string' || !opts[name]!.trim() || opts[name]!.includes('\u0000')) {
            throw new Error(`Explicit ${name} is required; no market defaults or business-profile guesses`);
        }
    }
}
function normalize(terms: string[]): string[] {
    return [...new Set(terms.map(term => term.toLowerCase().replace(/\s+/g, ' ').trim()).filter(Boolean))].sort();
}
function taskFor(keywords: string[], locationName: string, languageName: string) {
    return { keywords, location_name: locationName, language_name: languageName, search_partners: false };
}
function safeBid(exact: string | null): number | null {
    if (exact === null) return null;
    const display = Number(exact);
    try {
        return Number.isFinite(display) && decimalUsd(String(display)) === exact ? display : null;
    } catch { return null; }
}
async function receiptVolumes(operationId: string, requested: string[]) {
    const stored = await getDataForSeoReceipt(operationId);
    if (!stored?.responseBody || stored.receipt.status !== 'succeeded') {
        throw new Error(`Recover the private receipt for operationId ${operationId}; response evidence is unavailable. Do not retry with a new id.`);
    }
    const volumes: KeywordVolume[] = parseKeywordVolumes(stored.envelope, stored.responseBody, requested).map(fact => ({
        ...fact, competition: fact.competitionLabel,
        lowBid: safeBid(fact.lowBidUsd), highBid: safeBid(fact.highBidUsd),
    }));
    const returned = new Set(volumes.map(fact => fact.keyword));
    const providerRows=(stored.envelope as {tasks:Array<{result:Array<Record<string,unknown>>}>}).tasks[0].result;
    const scopes=new Map<string,{location_code:number;language_code:string}>();let unresolvedMarketRows=0;
    for(const row of providerRows){
        if(!Number.isSafeInteger(row.location_code)||Number(row.location_code)<1||typeof row.language_code!=='string'||!/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(row.language_code)){unresolvedMarketRows++;continue;}
        const scope={location_code:Number(row.location_code),language_code:row.language_code};scopes.set(JSON.stringify(scope),scope);
    }
    return { volumes, notReturned: requested.filter(term => !returned.has(term)), chargeState: stored.receipt.chargeState,
        resolvedMarkets:[...scopes.values()],resolvedMarket:scopes.size===1&&unresolvedMarketRows===0?[...scopes.values()][0]:null,unresolvedMarketRows,providerCostEvidence:stored.receipt.costEvidence??null };
}

/** Arbitrary research has a private receipt, never an invented site or native observation. */
export async function keywordVolumes(keywords: string[], opts: VolumeOptions = {}) {
    requiredOptions(opts);
    const market = providerMarket(opts.locationName, opts.languageName);
    const requested = normalize(keywords);
    if (!requested.length || requested.length > 1000) throw new Error('Expected 1..1000 unique normalized keywords; requests are never silently truncated');
    const context: ProviderContext = {
        kind: 'global-research', purpose: 'keyword-volume',
        manifest: {
            tool: 'keyword-volume', version: 1,
            callParameters: { keywords: requested, locationName: opts.locationName, languageName: opts.languageName },
            eligibility: { requestedTerms: requested },
        },
    };
    const answer = await call(ENDPOINT, taskFor(requested, opts.locationName, opts.languageName), {
        operationId: opts.operationId, context,
    });
    let facts;
    try { facts=await receiptVolumes(answer.operationId,requested); }
    catch(error){throw Object.assign(new Error(`Provider volume interpretation failed; charged private receipt retained under operationId ${answer.operationId}. Recover this same operation without a new-id retry. ${error instanceof Error?error.message:String(error)}`),{operationId:answer.operationId,retryable:false});}
    return {
        ...facts,
        requestedTerms: requested, market, requestedMarket: market, locationName: opts.locationName, languageName: opts.languageName,
        cost: answer.cost, costUsdExact: answer.costUsdExact, operationId: answer.operationId,
        replayed: answer.replayed, providerTaskId: answer.providerTaskId,
    };
}

type Eligibility = {
    candidateTerms: string[]; eligibleTerms: string[]; unmappedTerms: string[]; alreadyMeasuredTerms: string[];
};
function storedEligibility(context: ProviderContext): Eligibility {
    const manifest = context.manifest;
    const eligibility = manifest?.eligibility;
    if (manifest?.tool !== 'keyword-volume-enrich' || manifest.version !== 1 ||
        !eligibility || Array.isArray(eligibility) || typeof eligibility !== 'object') {
        throw new Error('Existing operation is not a keyword-volume-enrich intent; keep the original operationId');
    }
    const terms = (key: keyof Eligibility): string[] => {
        const value = eligibility[key];
        if (!Array.isArray(value) || !value.every(term => typeof term === 'string')) throw new Error('Invalid stored volume eligibility snapshot');
        return value as string[];
    };
    return {
        candidateTerms: terms('candidateTerms'), eligibleTerms: terms('eligibleTerms'),
        unmappedTerms: terms('unmappedTerms'), alreadyMeasuredTerms: terms('alreadyMeasuredTerms'),
    };
}

/** Bind the original candidate/mapping snapshot before spending; replay never re-derives it. */
export async function enrichCandidates(siteUrl: string, opts: VolumeOptions & { limit?: number } = {}) {
    requiredOptions(opts);
    const market = providerMarket(opts.locationName, opts.languageName);
    const limit = opts.limit ?? 1000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be an integer in 1..1000');
    if (!siteUrl?.trim()) throw new Error('Explicit canonical siteUrl is required');
    const callParameters = { siteUrl, locationName: opts.locationName, languageName: opts.languageName, limit };
    // Must precede even candidate reads: the paid payload belongs to the original root.
    const root = await getDataForSeoRequest(opts.operationId);
    let context: ProviderContext;
    let endpoint = ENDPOINT;
    let task: Record<string, unknown> | null;
    let eligibility: Eligibility;
    if (root) {
        eligibility = storedEligibility(root.context);
        context = { ...root.context, manifest: { ...root.context.manifest, callParameters } };
        endpoint = root.endpoint;
        task = root.task;
    } else {
        const owner = await getSiteContext(siteUrl);
        const report = await buildKeywordReport({ siteUrl: owner.siteUrl, limit: 1000, persist: false });
        const candidateTerms = normalize(report.keywords.map(row => row.keyword));
        const { mapped, unmapped, ambiguous } = await getMappedKeywords(owner, candidateTerms);
        if (ambiguous.length) throw new Error(`Ambiguous existing keyword mappings; no provider request sent: ${ambiguous.join(', ')}`);
        const mappedTerms = candidateTerms.filter(term => Object.hasOwn(mapped, term));
        const known = new Set(await knownVolumeKeywords(owner, market, mappedTerms));
        const alreadyMeasuredTerms = mappedTerms.filter(term => known.has(term));
        const eligibleTerms = mappedTerms.filter(term => !known.has(term)).slice(0, limit);
        eligibility = { candidateTerms, eligibleTerms, unmappedTerms: unmapped, alreadyMeasuredTerms };
        context = asSiteContext(owner, {
            market, keywordIds: Object.fromEntries(eligibleTerms.map(term => [term, mapped[term]])),
            manifest: { tool: 'keyword-volume-enrich', version: 1, callParameters, eligibility },
        });
        task = eligibleTerms.length ? taskFor(eligibleTerms, opts.locationName, opts.languageName) : null;
        if (task) await preflightProjection(context, 'keyword-volume');
    }
    if (task === null) {
        const noWork = await recordNoWorkOperation({ operationId: opts.operationId, endpoint, context });
        return {
            enriched: 0, withVolume: 0, zeroVolume: [], volumes: [], notReturned: [],
            unmappedTerms: eligibility.unmappedTerms, alreadyMeasured: eligibility.alreadyMeasuredTerms,
            requestedTerms: eligibility.eligibleTerms, market, requestedMarket: market, locationName: opts.locationName, languageName: opts.languageName,
            resolvedMarkets:[],resolvedMarket:null,unresolvedMarketRows:0,
            cost: 0, costUsdExact: null, chargeState: 'no-provider-charge',
            status: noWork.receipt.status, reason: noWork.receipt.reason,
            replayed: noWork.replayed, operationId: noWork.operationId, providerTaskId: null,
        };
    }
    // Reusing the stored task/context with only current callParameters changed lets
    // the central binding guard reject option changes before any paid dispatch.
    const answer = await call(endpoint, task, { operationId: opts.operationId, context });
    try {
        const facts = await receiptVolumes(answer.operationId, eligibility.eligibleTerms);
        const projection = await projectProviderFacts(answer.operationId);
        return {
            ...facts, enriched: facts.volumes.length,
            withVolume: facts.volumes.filter(fact => fact.searchVolume !== null && fact.searchVolume > 0).length,
            zeroVolume: facts.volumes.filter(fact => fact.searchVolume === 0).map(fact => fact.keyword),
            unmappedTerms: eligibility.unmappedTerms, alreadyMeasured: eligibility.alreadyMeasuredTerms,
            requestedTerms: eligibility.eligibleTerms, market, requestedMarket: market, locationName: opts.locationName, languageName: opts.languageName,
            cost: answer.cost, costUsdExact: answer.costUsdExact, operationId: answer.operationId,
            replayed: answer.replayed, providerTaskId: answer.providerTaskId, projection,
        };
    } catch (error) {
        throw Object.assign(new Error(`Native keyword-volume projection failed; charged private receipt retained under operationId ${answer.operationId}. Recover/project this same operation; do not retry with a new id. ${error instanceof Error ? error.message : String(error)}`),{operationId:answer.operationId,retryable:false});
    }
}
