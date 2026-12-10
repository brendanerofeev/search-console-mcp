import { readCentralRankHistory, type RankHistoryOptions } from '../../seo/history.js';

/** Retired compatibility entrypoint: never a second scheduled collector. */
export async function syncRunHandler(args: {
    siteUrl?: string;
    tasks?: ('rank' | 'sitemap' | 'index' | 'serp')[];
    rankDays?: number;
    inspectionBudget?: number;
}) {
    throw new Error('sync_run is retired. Use the single site-measurement collection workflow; no legacy provider request or database write was started.');
}

/**
 * index_coverage: indexed vs not, answered from the cache rather than by
 * spending URL Inspection quota.
 */
export async function indexCoverageHandler(args: {
    siteUrl: string;
    state?: string;
    listUrls?: boolean;
    limit?: number;
}) {
    const { readCentralIndexCoverage } = await import('../../seo/index-coverage.js');
    const payload = await readCentralIndexCoverage(args);
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

/** Historical query-to-page evidence is read from the single central measurement store. */
export async function rankHistoryHandler(args: RankHistoryOptions) {
    const payload = await readCentralRankHistory(args);
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}
