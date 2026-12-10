import { randomUUID } from 'node:crypto';
import { centralWrite } from '../store/central-writer.js';

export interface KeywordDecisionOptions {
    siteUrl: string;
    keywords: string[];
    decision: 'targeted' | 'rejected' | 'pending';
    targetPage?: string;
    clearTargetPage?: boolean;
    targetPosition?: number;
    priority?: number;
    notes?: string;
    decisionSource?: string;
}

type StoredKeyword = {
    id: string; query: string; is_target: boolean; goal_position: number | null;
    target_page_id: string | null; target_page_source: string | null;
    target_page_assigned_at: string | null; priority: number | null;
    target_notes: string | null; decided_at: string | null;
};

// WHY: tts-data/ADR-0010 — one operational target list, with atomic decision provenance.
export async function decideCentralKeywords(args: KeywordDecisionOptions) {
    if (!args.siteUrl.trim()) throw new Error('siteUrl is required.');
    if (!['targeted', 'rejected', 'pending'].includes(args.decision)) throw new Error('Invalid keyword decision.');
    if (!Array.isArray(args.keywords) || args.keywords.length < 1 || args.keywords.length > 1000) throw new Error('Provide 1..1000 keywords.');
    const keywords = [...new Set(args.keywords.map(value => {
        if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Invalid keyword.');
        return value.trim().toLowerCase().replace(/\s+/g, ' ');
    }))];
    if (args.targetPosition !== undefined && (!Number.isInteger(args.targetPosition) || args.targetPosition < 1)) throw new Error('targetPosition must be a positive integer.');
    if (args.priority !== undefined && (!Number.isInteger(args.priority) || args.priority < 1 || args.priority > 5)) throw new Error('priority must be an integer from 1 to 5.');
    if (args.targetPage !== undefined) {
        const url = new URL(args.targetPage);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('targetPage must be an absolute HTTP(S) URL.');
    }
    if (args.targetPage !== undefined && args.clearTargetPage) throw new Error('Specify targetPage or clearTargetPage, not both.');
    if (args.decision !== 'targeted' && (args.targetPosition !== undefined || args.targetPage !== undefined || args.clearTargetPage)) throw new Error('Goal/page changes require a targeted decision.');

    const requestId = randomUUID();
    const decidedAt = new Date().toISOString();
    return centralWrite(async client => {
        // Serialize target edits for the exact property; never map a prefix to its host.
        const sites = await client.query<{ id: string; brand_terms: string[] }>(
            'select id, brand_terms from seo.site where gsc_property=$1 for update', [args.siteUrl]);
        if (sites.rows.length !== 1) throw new Error('An unambiguous existing central site/property mapping is required.');
        const site = sites.rows[0];
        const results: Array<{ keyword: string; decision: string; goalPosition: number | null }> = [];
        for (const keyword of keywords) {
            await client.query(`insert into seo.keyword(site_id,query,brand) values ($1,$2,$3)
                on conflict(site_id,query) do nothing`, [site.id, keyword,
                (site.brand_terms ?? []).some(term => term.trim() !== '' && keyword.includes(term.toLowerCase()))]);
            const found = await client.query<StoredKeyword>(`select id,query,is_target,goal_position,target_page_id,
                target_page_source,target_page_assigned_at::text as target_page_assigned_at,
                priority,target_notes,decided_at::text as decided_at
                from seo.keyword where site_id=$1 and query=$2 for update`, [site.id, keyword]);
            const before = found.rows[0];
            if (!before) throw new Error('Canonical keyword could not be resolved.');
            let goal = before.goal_position;
            let pageId = before.target_page_id;
            let pageSource = before.target_page_source;
            let pageAssignedAt = before.target_page_assigned_at;
            let ownerChanged = false;
            if (args.decision === 'targeted') {
                // A historical or rejected goal is not implicit approval for a new target.
                goal = args.targetPosition ?? (before.is_target ? before.goal_position : null);
                if (goal === null) throw new Error(`An explicit goal is required for new target: ${keyword}`);
                if (args.targetPage !== undefined) {
                    await client.query(`insert into seo.page(site_id,canonical_url) values ($1,$2)
                        on conflict(site_id,canonical_url) do nothing`, [site.id, args.targetPage]);
                    const page = await client.query<{ id: string }>('select id from seo.page where site_id=$1 and canonical_url=$2', [site.id, args.targetPage]);
                    if (!page.rows[0]) throw new Error('Target page mapping could not be resolved.');
                    pageId = page.rows[0].id;
                    pageSource = 'manual';
                    if (before.target_page_id !== pageId || before.target_page_source !== 'manual') {
                        pageAssignedAt = decidedAt;
                        ownerChanged = true;
                    }
                } else if (args.clearTargetPage) {
                    pageId = null; pageSource = null; pageAssignedAt = null; ownerChanged = true;
                }
            }
            const priority = args.priority ?? before.priority;
            const notes = args.notes ?? before.target_notes;
            const updated = await client.query<StoredKeyword>(`update seo.keyword set is_target=$2,goal_position=$3,
                target_page_id=$4,target_page_source=$5,
                target_page_assigned_at=case when $10::boolean then $6::timestamptz else target_page_assigned_at end,
                priority=$7,target_notes=$8,
                decided_at=($9::timestamptz at time zone 'Australia/Brisbane')::date
                where id=$1 returning id,query,is_target,goal_position,target_page_id,target_page_source,
                target_page_assigned_at::text as target_page_assigned_at,priority,target_notes,decided_at::text as decided_at`,
                [before.id, args.decision === 'targeted', goal, pageId, pageSource, pageAssignedAt, priority, notes, decidedAt, ownerChanged]);
            const after = updated.rows[0];
            await client.query(`insert into seo.keyword_decision_event
                (site_id,keyword_id,gsc_property,decision,applied_to_current,goal_position,target_page_url,
                 priority,notes,previous_state,resulting_state,original_decided_at,recorded_at,origin,origin_store,source_key,provenance)
                values ($1,$2,$3,$4,true,$5,$6,$7,$8,$9,$10,$11,clock_timestamp(),'search-console-mcp','tts-data-native',$12,$13)`,
                [site.id, before.id, args.siteUrl, args.decision, goal, args.targetPage ?? null, priority, notes,
                 before, after, decidedAt, `${requestId}:${before.id}`, {
                    surface: 'keyword_decide', requestId, decisionSource: args.decisionSource ?? null,
                    evidence: 'recorded tool invocation; not independent proof of historical human approval',
                 }]);
            results.push({ keyword, decision: args.decision, goalPosition: args.decision === 'targeted' ? goal : null });
        }
        const active = await client.query<{ count: string }>('select count(*)::text as count from seo.keyword where site_id=$1 and is_target', [site.id]);
        return { updated: results, activeTargets: Number(active.rows[0].count), store: 'tts-data', requestId,
            note: 'Canonical targets and decision provenance were updated atomically. Tracking reads this same target list; no second target store or profile list is written.' };
    });
}
