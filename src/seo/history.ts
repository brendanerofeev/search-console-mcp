import { centralQuery } from '../store/central.js';

export interface RankHistoryOptions {
    siteUrl: string;
    query?: string;
    page?: string;
    days?: number;
    mode?: 'series' | 'movers';
    limit?: number;
    minImpressions?: number;
}

function integer(value: number, name: string, maximum: number): number {
    if (!Number.isInteger(value) || value < 1 || value > maximum) {
        throw new Error(`${name} must be an integer between 1 and ${maximum}.`);
    }
    return value;
}

function numeric(value: unknown): number {
    return Number(value);
}

function position(value: unknown): number {
    return Number(numeric(value).toFixed(1));
}

/**
 * WHY: tts-data/ADR-0009 — query-to-page history has its own grain. Separate central query and page totals
 * cannot reconstruct it, and raw append-only imports must never be summed.
 */
export async function readCentralRankHistory(args: RankHistoryOptions) {
    const days = integer(args.days ?? 90, 'days', 100_000);
    const limit = integer(args.limit ?? 20, 'limit', 1_000);
    const minImpressions = args.minImpressions ?? 10;
    if (!Number.isFinite(minImpressions) || minImpressions < 0) {
        throw new Error('minImpressions must be a finite non-negative number.');
    }
    if (!args.siteUrl.trim()) throw new Error('siteUrl is required.');
    const mode = args.mode ?? (args.query ? 'series' : 'movers');
    if (mode !== 'series' && mode !== 'movers') throw new Error('Unsupported rank history mode.');
    if (args.page && mode !== 'series') throw new Error('page filtering requires series mode.');

    const measurement = {
        store: 'tts-data',
        source: 'search-console',
        grain: 'date-query-page',
        note: 'Query-page observations, not property totals or localized SERP ranks. Missing dates do not establish zero traffic or collection failures. Device and country are unspecified in this source grain.',
    };

    if (mode === 'series') {
        if (!args.query) throw new Error("mode 'series' requires a query.");
        const rows = await centralQuery<{
            date: string;
            clicks: string;
            impressions: string;
            position: string | null;
            captured_at: string;
        }>(
            `select observed_at::text as date, sum(clicks)::text as clicks,
                    sum(impressions)::text as impressions,
                    (sum(position * impressions) / nullif(sum(impressions), 0))::text as position,
                    max(captured_at)::text as captured_at
               from seo.obs_search_performance_query_page_latest
              where gsc_property = $1 and query = $2
                and observed_at >= current_date - $3::int
                ${args.page ? 'and page = $4' : ''}
              group by observed_at order by observed_at`,
            args.page ? [args.siteUrl, args.query, days, args.page] : [args.siteUrl, args.query, days]
        );
        const series = rows.map(row => ({
            date: row.date,
            position: row.position === null ? null : position(row.position),
            clicks: numeric(row.clicks),
            impressions: numeric(row.impressions),
        }));
        const first = series[0];
        const last = series[series.length - 1];
        const capturedAt = rows.map(row => row.captured_at).sort().at(-1) ?? null;
        return {
            siteUrl: args.siteUrl,
            query: args.query,
            days,
            points: series.length,
            movement: first?.position != null && last?.position != null
                ? Number((first.position - last.position).toFixed(2)) : null,
            from: first ?? null,
            to: last ?? null,
            series,
            measurement: { ...measurement, snapshotCapturedAt: capturedAt },
        };
    }

    const rows = await centralQuery<{
        query: string;
        impr_before: string;
        impr_after: string;
        pos_before: string;
        pos_after: string;
    }>(
        `with observations as (
           select observed_at, query, impressions, position
             from seo.obs_search_performance_query_page_latest
            where gsc_property = $1 and observed_at >= current_date - $2::int
         ), bounds as (
           select min(observed_at) + ((max(observed_at) - min(observed_at)) / 2) as mid
             from observations
         )
         select query,
                sum(impressions) filter (where observed_at < mid)::text as impr_before,
                sum(impressions) filter (where observed_at >= mid)::text as impr_after,
                (sum(position * impressions) filter (where observed_at < mid)
                  / nullif(sum(impressions) filter (where observed_at < mid), 0))::text as pos_before,
                (sum(position * impressions) filter (where observed_at >= mid)
                  / nullif(sum(impressions) filter (where observed_at >= mid), 0))::text as pos_after
           from observations cross join bounds
          group by query
         having sum(impressions) filter (where observed_at < mid) > 0
            and sum(impressions) filter (where observed_at >= mid) > 0
            and sum(impressions) >= $3`,
        [args.siteUrl, days, minImpressions]
    );
    const shaped = rows.map(row => ({
        query: row.query,
        positionBefore: position(row.pos_before),
        positionAfter: position(row.pos_after),
        movement: Number((numeric(row.pos_before) - numeric(row.pos_after)).toFixed(1)),
        impressions: numeric(row.impr_before) + numeric(row.impr_after),
    })).sort((a, b) => b.movement - a.movement || a.query.localeCompare(b.query));
    return {
        siteUrl: args.siteUrl,
        days,
        note: 'Positive movement = climbing (position number decreased).',
        climbers: shaped.filter(row => row.movement > 0).slice(0, limit),
        fallers: shaped.filter(row => row.movement < 0).slice(-limit).reverse(),
        measurement,
    };
}
