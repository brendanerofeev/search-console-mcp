import { centralQuery } from '../store/central.js';

/** Read operational intent directly; observing a term never makes it an approved target. */
export async function listCentralTargets(siteUrl: string) {
    const sites = await centralQuery<{ id: string; primary_location: string | null; country: string | null; language: string | null; device: string | null }>(
        'select id,primary_location,country,language,device from seo.site where gsc_property=$1', [siteUrl]);
    if (sites.length !== 1) throw new Error('An unambiguous central site/property mapping is required.');
    const site = sites[0];
    const targets = await centralQuery<{
        keyword: string; goal_position: number | null; priority: number | null; notes: string | null;
        target_page: string | null; owner_source: string | null; owner_assigned_at: string | null;
        page_mapping_valid: boolean | null; decided_at: string | null; intent_verdict: string | null;
        event_id: string | null; provenance: unknown;
    }>(`select k.query as keyword,k.goal_position,k.priority,k.target_notes as notes,
              p.canonical_url as target_page,k.target_page_source as owner_source,
              k.target_page_assigned_at::text as owner_assigned_at,
              case when k.target_page_id is null then null else p.site_id=k.site_id end as page_mapping_valid,
              k.decided_at::text as decided_at,k.intent_verdict,e.id as event_id,e.provenance
         from seo.keyword k
         left join seo.page p on p.id=k.target_page_id
         left join lateral (
           select id,provenance from seo.keyword_decision_event
            where keyword_id=k.id and applied_to_current
            order by recorded_at desc,id desc limit 1
         ) e on true
        where k.site_id=$1 and k.is_target
        order by k.priority nulls last,k.query`, [site.id]);
    return {
        siteUrl, store: 'tts-data', count: targets.length,
        market: { location: site.primary_location, country: site.country, language: site.language, device: site.device },
        note: 'Canonical operational targets, not independently verified historical human approval. Unknown goals, owners and market settings remain null.',
        targets: targets.map(row => ({
            keyword: row.keyword, goalPosition: row.goal_position, priority: row.priority,
            targetPage: row.target_page, ownerSource: row.owner_source, ownerAssignedAt: row.owner_assigned_at,
            pageMappingValid: row.page_mapping_valid, decidedAt: row.decided_at,
            intentVerdict: row.intent_verdict, notes: row.notes,
            decisionEvent: row.event_id ? { id: row.event_id, provenance: row.provenance } : null,
        })),
    };
}
