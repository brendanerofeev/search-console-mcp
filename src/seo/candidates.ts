/**
 * Keyword opportunity mining.
 *
 * Search Console records every query a site has appeared for, including ones
 * nobody targeted. That archive is the best candidate source available and it
 * costs nothing — unlike keyword tools, it is evidence that Google already
 * associates the site with the term.
 *
 * What this CANNOT tell you: total search demand. Impressions are demand
 * filtered through your current visibility, so a term you rank #90 for shows a
 * fraction of its real volume, and a term you have never appeared for shows
 * nothing at all. Absolute volume needs Google Ads Keyword Planner or a paid
 * tool; see docs. Treat impressions as "demand we can already see".
 */
import { centralQuery as query } from '../store/central.js';

// A relational projection, not another cache: preserve the query-page grain and
// resolve append-only source revisions before any opportunity aggregation.
const HISTORY = `(select gsc_property as site_url, observed_at as date,
                         query, page, clicks, impressions, ctr, position
                    from seo.obs_search_performance_query_page_latest)`;

/** Rough organic CTR by position. Used to spot ranking-fine-but-not-clicked. */
const EXPECTED_CTR: Record<number, number> = {
    1: 0.27, 2: 0.15, 3: 0.11, 4: 0.08, 5: 0.06,
    6: 0.05, 7: 0.04, 8: 0.033, 9: 0.03, 10: 0.025,
};
function expectedCtr(position: number): number {
    if (position <= 10) return EXPECTED_CTR[Math.max(1, Math.round(position))] ?? 0.025;
    if (position <= 20) return 0.01;
    return 0.003;
}

export type Opportunity =
    | 'striking_distance'
    | 'low_ctr'
    | 'rising'
    | 'falling'
    | 'cannibalised'
    | 'deep_potential';

export interface Candidate {
    query: string;
    opportunity: Opportunity;
    /** 0-100. Comparable only within a site. */
    score: number;
    impressions: number;
    clicks: number;
    position: number;
    /** Weighted position in the earlier half of the window, when available. */
    positionBefore: number | null;
    movement: number | null;
    /** Most impression-bearing observed page in this report window, not a current-rank claim. */
    page: string | null;
    pagesCompeting: number;
    /** Query marginals preferred; joint-history fallback is explicit and never unioned into them. */
    metricGrain: string;
    metricSpanDays: number;
    ctr: number;
    expectedCtr: number;
    /** Estimated extra monthly clicks if the fix lands. */
    clickUpside: number;
    reason: string;
}

interface Row {
    query: string;
    span_days: string | null;
    impressions: string;
    clicks: string;
    position: string;
    pos_before: string | null;
    pos_after: string | null;
    pages: string;
    top_page: string | null;
    metric_grain: string;
}

export interface MineOptions {
    siteUrl: string;
    days?: number;
    minImpressions?: number;
    limit?: number;
    /** Restrict to one opportunity class. */
    opportunity?: Opportunity;
}

/**
 * Mine candidates from the rank archive and classify each by the action it
 * implies. One row per query — the highest-value classification wins, so the
 * output is a worklist rather than a pile of overlapping observations.
 */
export async function mineCandidates(opts: MineOptions): Promise<Candidate[]> {
    const days = opts.days ?? 90;
    const minImpressions = opts.minImpressions ?? 10;

    const rows = await query<Row>(
        `WITH marginal AS (
           SELECT DISTINCT ON (q.site_id,q.observed_at,q.keyword_id,q.device,q.country)
                  q.observed_at AS date,lower(regexp_replace(btrim(q.query),'[[:space:]]+',' ','g')) AS query,q.clicks,q.impressions,q.position
             FROM seo.obs_search_performance_query q
             JOIN seo.site s ON s.id=q.site_id
             LEFT JOIN seo.collection_run cr ON cr.id=q.collection_run_id
            WHERE s.gsc_property=$1 AND q.observed_at>=CURRENT_DATE-$2::int
              AND (q.collection_run_id IS NULL OR cr.status='ok')
            ORDER BY q.site_id,q.observed_at,q.keyword_id,q.device,q.country,q.collected_at DESC,q.id DESC
         ), joint AS (
           SELECT date,lower(regexp_replace(btrim(query),'[[:space:]]+',' ','g')) AS query,
                  page,clicks,impressions,position
             FROM ${HISTORY} history WHERE site_url=$1 AND date>=CURRENT_DATE-$2::int
         ), metrics AS (
           SELECT date,query,clicks,impressions,position,'date-query-device-country'::text AS metric_grain FROM marginal
           UNION ALL
           SELECT date,query,clicks,impressions,position,'date-query-page'::text FROM joint
            WHERE NOT EXISTS (SELECT 1 FROM marginal)
         ), page_totals AS (
           SELECT query,page,sum(impressions) AS impressions FROM joint
            WHERE page<>'' AND impressions>0 GROUP BY query,page
         ), ownership AS (
           SELECT query,count(*) AS pages,
                  (array_agg(page ORDER BY impressions DESC,page))[1] AS top_page
             FROM page_totals GROUP BY query
         ), span AS (
           SELECT min(date) AS lo,max(date) AS hi FROM metrics
         ), mid AS (SELECT (lo+((hi-lo)/2))::date AS m FROM span)
         SELECT r.query,(SELECT (hi-lo)+1 FROM span) AS span_days,
                sum(r.impressions) AS impressions,sum(r.clicks) AS clicks,
                (sum(r.position*r.impressions)/nullif(sum(r.impressions),0)) AS position,
                (sum(r.position*r.impressions) FILTER(WHERE r.date<m.m)
                  /nullif(sum(r.impressions) FILTER(WHERE r.date<m.m),0)) AS pos_before,
                (sum(r.position*r.impressions) FILTER(WHERE r.date>=m.m)
                  /nullif(sum(r.impressions) FILTER(WHERE r.date>=m.m),0)) AS pos_after,
                coalesce(o.pages,0) AS pages,o.top_page,max(r.metric_grain) AS metric_grain
           FROM metrics r CROSS JOIN mid m LEFT JOIN ownership o ON o.query=r.query
          GROUP BY r.query,o.pages,o.top_page
         HAVING sum(r.impressions)>0 AND sum(r.impressions)>=$3`,        [opts.siteUrl, days, minImpressions]
    );

    // Normalise impressions to a monthly rate so upside figures are comparable.
    //
    // Scale by the observed calendar span, not the requested window. Missing
    // query dates do not establish either zero traffic or failed collection. The archive is
    // younger than most windows people ask for, and using the requested window
    // silently understates every estimate (11 days of data asked for over 90
    // reports ~1/8th of the real rate) — which would distort the prioritisation
    // these numbers exist to drive.
    const spanDays = Math.max(1, Number(rows[0]?.span_days ?? days) || days);
    const monthScale = 30 / spanDays;

    const candidates = rows.map((r): Candidate => {
        const impressions = Number(r.impressions);
        const clicks = Number(r.clicks);
        const position = Number(r.position);
        const before = r.pos_before == null ? null : Number(r.pos_before);
        const after = r.pos_after == null ? null : Number(r.pos_after);
        const movement = before != null && after != null ? before - after : null;
        const pages = Number(r.pages);
        const ctr = impressions > 0 ? clicks / impressions : 0;
        const expected = expectedCtr(position);
        const monthlyImpressions = impressions * monthScale;

        let opportunity: Opportunity;
        let score: number;
        let clickUpside: number;
        let reason: string;

        if (pages > 1 && position > 5) {
            // Two of our own pages splitting authority for one query.
            opportunity = 'cannibalised';
            clickUpside = monthlyImpressions * (expectedCtr(Math.max(1, position - 5)) - ctr);
            score = Math.min(100, Math.log10(impressions + 1) * 22 + pages * 6);
            reason = `${pages} URLs appeared for this query (average position ${position.toFixed(1)}). Review intent and intended page ownership; multiple ranking URLs alone do not prove cannibalisation.`;
        } else if (position >= 11 && position <= 20) {
            // The classic quick win: page 2, one push from page 1.
            opportunity = 'striking_distance';
            clickUpside = monthlyImpressions * (expectedCtr(8) - ctr);
            score = Math.min(100, Math.log10(impressions + 1) * 26 + (20 - position) * 2.5);
            reason = `Position ${position.toFixed(1)} — page 2. Under the heuristic CTR assumption, reaching the top 10 is estimated at ${Math.round(clickUpside)} additional clicks/month, not a measured outcome.`;
        } else if (position <= 10 && ctr < expected * 0.5 && impressions >= minImpressions * 2) {
            // Ranking is fine; the listing is not being clicked.
            opportunity = 'low_ctr';
            clickUpside = monthlyImpressions * (expected - ctr);
            score = Math.min(100, Math.log10(impressions + 1) * 24 + 20);
            reason = `Ranking ${position.toFixed(1)} with CTR ${(ctr * 100).toFixed(1)}% versus a heuristic ${(expected * 100).toFixed(0)}% benchmark. Review snippet, intent and search-result mix; this does not establish a title/meta defect.`;
        } else if (movement != null && movement <= -5) {
            opportunity = 'falling';
            clickUpside = monthlyImpressions * (expectedCtr(after ?? position) - ctr);
            score = Math.min(100, Math.log10(impressions + 1) * 20 + Math.abs(movement) * 1.5);
            reason = `Dropped ${Math.abs(movement).toFixed(1)} positions (${before?.toFixed(1)} → ${after?.toFixed(1)}). Regressions are usually cheaper to reverse than new ground.`;
        } else if (movement != null && movement >= 5) {
            opportunity = 'rising';
            clickUpside = monthlyImpressions * (expectedCtr(Math.max(1, position - 10)) - ctr);
            score = Math.min(100, Math.log10(impressions + 1) * 20 + movement);
            reason = `Climbing ${movement.toFixed(1)} positions (${before?.toFixed(1)} → ${after?.toFixed(1)}) — momentum worth reinforcing.`;
        } else {
            opportunity = 'deep_potential';
            clickUpside = monthlyImpressions * (expectedCtr(8) - ctr);
            score = Math.min(100, Math.log10(impressions + 1) * 16 + Math.max(0, (60 - position) / 4));
            reason = `Position ${position.toFixed(1)}, with an estimated ${Math.round(monthlyImpressions)} monthly impressions extrapolated from the archive span. Check indexing and intended page ownership before attributing the gap to content or authority.`;
        }

        return {
            query: r.query,
            opportunity,
            score: Math.round(score),
            impressions,
            clicks,
            position: Number(position.toFixed(1)),
            positionBefore: before == null ? null : Number(before.toFixed(1)),
            movement: movement == null ? null : Number(movement.toFixed(1)),
            page: r.top_page,
            pagesCompeting: pages,
            metricGrain: r.metric_grain,
            metricSpanDays: spanDays,
            ctr: Number(ctr.toFixed(4)),
            expectedCtr: expected,
            clickUpside: Math.max(0, Math.round(clickUpside)),
            reason,
        };
    });

    const filtered = opts.opportunity
        ? candidates.filter((c) => c.opportunity === opts.opportunity)
        : candidates;

    // Rank by score, then by the clicks actually on the table.
    return filtered
        .sort((a, b) => b.score - a.score || b.clickUpside - a.clickUpside)
        .slice(0, opts.limit ?? 50);
}

/** How much history the archive actually holds — context for any rate estimate. */
export interface ArchiveSpan {
    /** Calendar days actually carrying rows. */
    daysHeld: number;
    /** First to last inclusive. This is the denominator every rate is scaled by. */
    spanDays: number;
    /** Days inside the span with no rows at all. */
    gapDays: number;
    from: string | null;
    to: string | null;
}

/**
 * Days of history actually held for a site.
 *
 * `daysHeld` and `spanDays` are reported separately because they diverge and the
 * difference matters: an archive with 2 days of rows spread across a 5-day span
 * was previously reported as "5 days held", which overstates coverage and — since
 * rates are scaled by the span — quietly understates every estimate built on it.
 *
 * Rates stay scaled by `spanDays`, not `daysHeld`: Search Console omits days a
 * query drew no impressions, so a gap cannot be distinguished from a genuinely
 * quiet day. Dividing by the wider span therefore under-claims rather than
 * inflates, and `gapDays` makes the uncertainty visible instead of hiding it.
 */
export async function archiveSpan(siteUrl: string): Promise<ArchiveSpan> {
    const [row] = await query<{ lo: string | null; hi: string | null; span: string | null; held: string | null }>(
        `SELECT MIN(date)::text AS lo, MAX(date)::text AS hi,
                (MAX(date) - MIN(date)) + 1 AS span,
                COUNT(DISTINCT date)        AS held
           FROM ${HISTORY} history WHERE site_url = $1`,
        [siteUrl]
    );
    const spanDays = Number(row?.span ?? 0);
    const daysHeld = Number(row?.held ?? 0);
    return {
        daysHeld,
        spanDays,
        gapDays: Math.max(0, spanDays - daysHeld),
        from: row?.lo ?? null,
        to: row?.hi ?? null,
    };
}

/**
 * Warnings a reader needs before trusting any rate built on this archive.
 *
 * The archive is younger than the windows people ask for — collection started
 * long after the properties did — so a 90-day report can be extrapolated from a
 * fortnight without saying so. Search Console still holds ~16 months, so the
 * remedy is named here rather than left to be rediscovered.
 */
export function archiveNotes(span: ArchiveSpan, requestedDays: number): string[] {
    const notes: string[] = [];

    if (span.spanDays === 0) {
        notes.push(
            'The joint query-page archive has no history for this property; page ownership evidence from this grain is unavailable. ' +
            'Independent query marginals may still be measured. Use the central history/backfill workflow; the legacy rank_backfill writer is retired.'
        );
        return notes;
    }

    // Under half the requested window is the point where the multiplier starts
    // doing more work than the data.
    if (span.spanDays < requestedDays / 2) {
        notes.push(
            `The joint query-page archive spans ${span.spanDays} days (${span.from}..${span.to}) but ${requestedDays} days were requested. ` +
            'Query-marginal coverage can differ: check each candidate metricGrain and metricSpanDays before interpreting estimated monthly rates. ' +
            'Use the central history/backfill workflow, not the retired legacy rank_backfill writer.'
        );
    }

    if (span.gapDays > 0) {
        notes.push(
            `The joint archive has ${span.gapDays} date(s) without rows inside its ${span.spanDays}-day span (${span.daysHeld} dates carry observations). ` +
            'These gaps do not distinguish quiet dates, filtered query data or collection omissions; they are not proof of zero traffic or failed sync.'
        );
    }

    return notes;
}
