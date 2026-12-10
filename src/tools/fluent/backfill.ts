/** Retired compatibility entrypoint; collection belongs to site-measurement. */
export async function rankBackfillHandler(_args: {
    siteUrl: string;
    chunkDays?: number;
    force?: boolean;
    maxDays?: number;
}) {
    throw new Error('rank_backfill is retired. Use the single site-measurement historical collection workflow; no legacy provider request or database write was started.');
}
