/** Explicit-market volume tools backed by durable provider operations. */
import { keywordVolumes, enrichCandidates } from '../../dataforseo/volume.js';

type RequiredVolumeArgs = { operationId?: string; locationName?: string; languageName?: string };
function requireOperation(args: RequiredVolumeArgs) {
    if (typeof args.operationId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(args.operationId)) {
        throw new Error('Caller-supplied stable UUID operationId is required');
    }
    for (const name of ['locationName', 'languageName'] as const) {
        if (typeof args[name] !== 'string' || !args[name]!.trim() || args[name]!.includes('\u0000')) {
            throw new Error(`Explicit ${name} is required; no market defaults`);
        }
    }
}

export async function keywordVolumeHandler(args: RequiredVolumeArgs & { keywords: string[] }) {
    requireOperation(args);
    const { volumes, ...result } = await keywordVolumes(args.keywords, {
        operationId: args.operationId, locationName: args.locationName, languageName: args.languageName,
    });
    const withDemand = volumes.filter(fact => fact.searchVolume !== null && fact.searchVolume > 0);
    const zero = volumes.filter(fact => fact.searchVolume === 0).map(fact => fact.keyword);
    const noData = volumes.filter(fact => fact.searchVolume === null).map(fact => fact.keyword);
    return {
        content: [{
            type: 'text' as const,
            text: JSON.stringify({
                ...result, requested: result.requestedTerms.length, returned: volumes.length,
                summary: {
                    withDemand: withDemand.length, zeroVolume: zero.length, noData: noData.length,
                    notReturned: result.notReturned.length,
                    knownMonthlyVolumeSubtotal: withDemand.reduce((sum, fact) => sum + fact.searchVolume!, 0),
                    totalMonthlyVolume: noData.length || result.notReturned.length ? null : withDemand.reduce((sum, fact) => sum + fact.searchVolume!, 0),
                },
                keywords: [...volumes].sort((a, b) => (b.searchVolume ?? -1) - (a.searchVolume ?? -1)),
                zeroVolume: zero, noData,
                note: 'Zero is measured; null and notReturned are unknown, not zero. Exact USD strings are canonical; numeric amounts are compatibility displays. Google Ads volume is not Search Console impressions.',
            }, null, 2),
        }],
    };
}

export async function keywordVolumeEnrichHandler(args: RequiredVolumeArgs & { siteUrl: string; limit?: number }) {
    requireOperation(args);
    const result = await enrichCandidates(args.siteUrl, {
        operationId: args.operationId, locationName: args.locationName, languageName: args.languageName, limit: args.limit,
    });
    return {
        content: [{
            type: 'text' as const,
            text: JSON.stringify({
                siteUrl: args.siteUrl, ...result,
                note: result.chargeState === 'no-provider-charge'
                    ? 'Durable no-work intent: no eligible mapped terms in the original snapshot; no provider request or charge.'
                    : 'Only existing uniquely mapped keywords are projected. Zero is measured; null and notReturned are unknown. Recover this operationId rather than requesting again if projection needs repair.',
            }, null, 2),
        }],
    };
}
