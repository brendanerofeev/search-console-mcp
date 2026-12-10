import { buildKeywordReport } from '../../seo/aggregate.js';
import { decideCentralKeywords, type KeywordDecisionOptions } from '../../seo/decisions.js';
import { listCentralTargets } from '../../seo/targets.js';

/**
 * keyword_report: the aggregated candidate list for a site, from every source,
 * for a human to pick targets from.
 */
export async function keywordReportHandler(args: {
    siteUrl: string;
    days?: number;
    minImpressions?: number;
    limit?: number;
    persist?: boolean;
}) {
    const report = await buildKeywordReport({ ...args, persist: args.persist ?? true });
    return { content: [{ type: 'text' as const, text: JSON.stringify(report, null, 2) }] };
}

export async function keywordTargetsHandler(args: { siteUrl: string }) {
    const payload = await listCentralTargets(args.siteUrl);
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

/** Record target actions in the single canonical store and its provenance ledger. */
export async function keywordDecideHandler(args: KeywordDecisionOptions) {
    const payload = await decideCentralKeywords(args);
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}
