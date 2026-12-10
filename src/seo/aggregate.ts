/**
 * Aggregate keyword candidates from every source into one reviewable report.
 *
 * The point of keeping provenance is that agreement between independent sources
 * is itself evidence. A term the business genuinely offers (profile) AND that
 * Google already shows us for (Search Console) is a far safer bet than either
 * signal alone: one proves relevance, the other proves demand exists.
 */
import { centralQuery as query } from '../store/central.js';
import { getProfile, type SiteProfile } from '../store/profiles.js';
import { mineCandidates, archiveSpan, archiveNotes, type ArchiveSpan, type Candidate } from './candidates.js';
import { generateFromProfile, type ProfileKeyword } from './profile-keywords.js';

export type Source = 'gsc' | 'profile' | 'serper' | 'ads' | 'manual';

export interface AggregatedKeyword {
    keyword: string;
    sources: Source[];
    /** Combined 0-100. Corroboration across sources is rewarded. */
    score: number;
    /** Measured, from Search Console. Null when we have never appeared. */
    impressions: number | null;
    position: number | null;
    clickUpside: number | null;
    opportunity: string | null;
    metricGrain: string | null;
    metricSpanDays: number | null;
    /** Structural, from the business profile. */
    pattern: string | null;
    service: string | null;
    location: string | null;
    intent: string | null;
    /** Page Google currently associates with the term, if any. */
    page: string | null;
    status: string;
    rationale: string;
}

export interface ReportOptions {
    siteUrl: string;
    days?: number;
    minImpressions?: number;
    limit?: number;
    /** Legacy compatibility flag: reports are derived, not another operational cache. */
    persist?: boolean;
}

export interface KeywordReport {
    siteUrl: string;
    customer: string | null;
    profileReviewed: boolean;
    archive: ArchiveSpan;
    counts: Record<string, number>;
    keywords: AggregatedKeyword[];
    gaps: string[];
    notes: string[];
}

function norm(keyword: string): string {
    return keyword.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Build the aggregated candidate report for a site.
 */
export async function buildKeywordReport(opts: ReportOptions): Promise<KeywordReport> {
    const profile = await getProfile(opts.siteUrl);
    if (!profile) throw new Error(`No site profile for ${opts.siteUrl}.`);

    const notes: string[] = [];
    const days = opts.days ?? 90;

    const [measured, span] = await Promise.all([
        mineCandidates({ siteUrl: opts.siteUrl, days, minImpressions: opts.minImpressions ?? 5, limit: 500 }),
        archiveSpan(opts.siteUrl),
    ]);

    notes.push(...archiveNotes(span, days));
    notes.push('Click-upside estimates assume a heuristic CTR curve and archive-span extrapolation; they are not measured enquiries, a revenue forecast or proof of a specific ranking cause.');

    let structural: ProfileKeyword[] = [];
    if (profile.profileReviewedAt) {
        structural = generateFromProfile(profile);
    } else {
        notes.push(
            'Business profile is not reviewed, so no profile-derived candidates were generated. ' +
            'Only terms the site already appears for are listed — which cannot surface a service ' +
            'it sells but has never ranked for.'
        );
    }

    const byKeyword = new Map<string, AggregatedKeyword>();

    for (const c of measured) {
        byKeyword.set(norm(c.query), {
            keyword: norm(c.query),
            sources: ['gsc'],
            score: c.score,
            impressions: c.impressions,
            position: c.position,
            clickUpside: c.clickUpside,
            opportunity: c.opportunity,
            metricGrain: c.metricGrain,
            metricSpanDays: c.metricSpanDays,
            pattern: null, service: null, location: null, intent: null,
            page: c.page,
            status: 'pending',
            rationale: c.reason,
        });
    }

    for (const p of structural) {
        const key = norm(p.keyword);
        const existing = byKeyword.get(key);
        if (existing) {
            // Corroborated: the business offers it AND Google already shows us.
            existing.sources.push('profile');
            existing.pattern = p.pattern;
            existing.service = p.service ?? null;
            existing.location = p.location ?? null;
            existing.intent = p.intent;
            existing.score = Math.min(100, existing.score + 15);
            existing.rationale +=
                ` Profile vocabulary also suggests possible relevance (${p.pattern}); the query's actual search intent still needs checking.`;
        } else {
            byKeyword.set(key, {
                keyword: key,
                sources: ['profile'],
                // Structural confidence is worth less than measured demand,
                // because nothing here proves anyone searches for it.
                score: Math.round(p.confidence * 0.6),
                impressions: null, position: null, clickUpside: null, opportunity: null,
                metricGrain: null, metricSpanDays: null,
                pattern: p.pattern,
                service: p.service ?? null,
                location: p.location ?? null,
                intent: p.intent,
                page: null,
                status: 'pending',
                rationale:
                    `Suggested by the business profile (${p.pattern}), without a stored GSC candidate above this report's threshold in the last ${days} days. ` +
                    'This is not proof of zero impressions or zero demand. Check measured volume and search intent before targeting it.',
            });
        }
    }

    const keywords = [...byKeyword.values()]
        .sort((a, b) =>
            b.sources.length - a.sources.length ||
            b.score - a.score ||
            (b.clickUpside ?? 0) - (a.clickUpside ?? 0))
        .slice(0, opts.limit ?? 150);

    // Decisions are read even for persist:false; read-only reports must not make
    // every known target/rejection appear pending. seo.keyword owns active state.
    const decided = await query<{ keyword: string; status: string }>(
        `select k.query as keyword,
                case when k.is_target then 'targeted'
                     when e.decision in ('rejected','pending') then e.decision
                     when k.intent_verdict = 'reject' then 'rejected'
                     else 'pending' end as status
           from seo.keyword k join seo.site s on s.id=k.site_id
           left join lateral (
             select decision from seo.keyword_decision_event
              where keyword_id=k.id and applied_to_current
              order by recorded_at desc,id desc limit 1
           ) e on true
          where s.gsc_property=$1 and k.query=any($2::text[])`,
        [opts.siteUrl, keywords.map(k => k.keyword)]
    );
    const statuses = new Map(decided.map(row => [row.keyword, row.status]));
    for (const keyword of keywords) keyword.status = statuses.get(keyword.keyword) ?? 'pending';
    notes.push('Candidate scores are derived from central observations and profile vocabulary, not persisted into a second candidate/target store. Current target/decision status comes from tts-data; this is not independent proof of human approval. Use keyword_targets for the complete operational target list.');
    if (opts.persist) notes.push('The legacy persist flag does not write a duplicate candidate cache. Explicit keyword_decide actions persist centrally.');

    // Coverage gaps: services with no measured demand at all.
    const gaps: string[] = [];
    for (const service of profile.services) {
        const words = service.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
        const hit = measured.some((m) => words.some((w) => m.query.toLowerCase().includes(w)));
        if (!hit) gaps.push(service);
    }

    if (!process.env.GOOGLE_ADS_DEVELOPER_TOKEN) {
        notes.push(
            'No Google Ads volume: profile-derived terms carry no demand estimate, so they cannot ' +
            'be ranked against measured ones. Treat their order as structural confidence only.'
        );
    }

    const counts: Record<string, number> = {
        total: keywords.length,
        measured: keywords.filter((k) => k.sources.includes('gsc')).length,
        structural: keywords.filter((k) => k.sources.includes('profile')).length,
        corroborated: keywords.filter((k) => k.sources.length > 1).length,
    };

    return {
        siteUrl: opts.siteUrl,
        customer: profile.customer ?? null,
        profileReviewed: !!profile.profileReviewedAt,
        archive: span,
        counts,
        keywords,
        gaps,
        notes,
    };
}

export type { Candidate, SiteProfile };
