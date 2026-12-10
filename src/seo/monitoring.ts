import { createHash } from 'node:crypto';
import { centralWrite } from '../store/central-writer.js';

export type MonitorDecision = {
    operationId: string; siteUrl: string; keywords: string[];
    decision: 'monitor' | 'stop'; decisionSource: string; notes?: string;
};
const normalise = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** Explicit brand visibility, never an implicit SEO target, goal or programme upgrade. */
export async function decideCentralMonitoring(args: MonitorDecision) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.operationId)) throw new Error('Stable operationId UUID required.');
    if (typeof args.siteUrl !== 'string' || !args.siteUrl.trim() || args.siteUrl.includes('\0')) throw new Error('Exact site property required.');
    if (!['monitor', 'stop'].includes(args.decision)) throw new Error('Invalid monitoring decision.');
    if (typeof args.decisionSource !== 'string' || !args.decisionSource.trim() || args.decisionSource.includes('\0')) throw new Error('Actual decision source reference required.');
    if (args.notes !== undefined && (typeof args.notes !== 'string' || args.notes.includes('\0'))) throw new Error('Invalid notes.');
    if (!Array.isArray(args.keywords) || !args.keywords.length || args.keywords.length > 1000) throw new Error('Provide 1..1000 explicit brand queries.');
    const keywords = [...new Set(args.keywords.map(value => {
        if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Invalid keyword.');
        return normalise(value);
    }))].sort();
    const operationId = args.operationId.toLowerCase();
    const manifest = { version: 1, siteUrl: args.siteUrl, keywords, decision: args.decision, decisionSource: args.decisionSource, notes: args.notes ?? null };
    const requestFingerprint = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    return centralWrite(async client => {
        const held = async () => {
            const result = await client.query('select * from seo.keyword_monitor_command where operation_id=$1', [operationId]);
            const command = result.rows[0];
            if (!command) return null;
            if (command.request_fingerprint !== requestFingerprint) throw new Error('Operation id is bound to another monitoring intent; nothing changed.');
            const current = await client.query('select query from seo.keyword where site_id=$1 and is_monitored order by query', [command.site_id]);
            return { operationId, replayed: true, recordedResult: command.recorded_result, currentMonitoredQueries: current.rows.map(row => row.query) };
        };
        const replay = await held(); if (replay) return replay;
        const sites = await client.query('select id,measurement_mode,brand_terms from seo.site where gsc_property=$1 for update', [args.siteUrl]);
        if (sites.rows.length !== 1) throw new Error('An exact unambiguous canonical site/property mapping is required.');
        const site = sites.rows[0];
        // A concurrent identical command may have committed while we waited for this site.
        const committed = await held(); if (committed) return committed;
        if (site.measurement_mode !== 'brand-monitoring') throw new Error('This action is for brand-monitoring sites only; full SEO goals use keyword_decide.');
        const brandTerms = (site.brand_terms as string[]).map(normalise).filter(Boolean);
        const resolved: Array<{ query: string; id: string | null; previous: unknown; matchingBrands: string[] }> = [];
        for (const query of keywords) {
            const matchingBrands = brandTerms.filter(term => query.includes(term));
            if (args.decision === 'monitor' && !matchingBrands.length) throw new Error(`Query is not supported by configured brand evidence: ${query}`);
            const result = await client.query(`select id,to_jsonb(k) as snapshot from seo.keyword k
                where site_id=$1 and lower(regexp_replace(btrim(query),'[[:space:]]+',' ','g'))=$2 for update`, [site.id, query]);
            if (result.rows.length > 1) throw new Error(`Ambiguous canonical keyword identity: ${query}`);
            resolved.push({ query, id: result.rows[0]?.id ?? null, previous: result.rows[0]?.snapshot ?? null, matchingBrands });
        }
        const recordedResult: Array<{ query: string; applied: boolean; monitored: boolean }> = [];
        for (const item of resolved) {
            let id = item.id;
            if (!id && args.decision === 'stop') {
                recordedResult.push({ query: item.query, applied: false, monitored: false }); continue;
            }
            if (!id) id = (await client.query('insert into seo.keyword(site_id,query,brand) values($1,$2,true) returning id', [site.id, item.query])).rows[0].id;
            await client.query(`update seo.keyword set is_monitored=$2,brand=case when $2 then true else brand end where id=$1`, [id, args.decision === 'monitor']);
            await client.query(`insert into seo.keyword_decision_event
                (site_id,keyword_id,gsc_property,decision,applied_to_current,goal_position,target_page_url,priority,notes,previous_state,resulting_state,original_decided_at,origin,origin_store,source_key,provenance)
                select k.site_id,k.id,$2,$3,true,k.goal_position,p.canonical_url,k.priority,$4,$5::jsonb,to_jsonb(k),null,'mcp-brand-monitor','central',$6,$7::jsonb
                from seo.keyword k left join seo.page p on p.id=k.target_page_id and p.site_id=k.site_id where k.id=$1`,
                [id, args.siteUrl, args.decision === 'monitor' ? 'monitored' : 'unmonitored', args.notes ?? null,
                    JSON.stringify(item.previous), `${operationId}:${item.query}`, JSON.stringify({ operationId, decisionSource: args.decisionSource,
                        matchingConfiguredBrandTerms: item.matchingBrands, approvalEvidence: 'caller-supplied reference, not independent proof of historical approval',
                        preservesSeoGoalAndOwner: true })]);
            recordedResult.push({ query: item.query, applied: true, monitored: args.decision === 'monitor' });
        }
        await client.query(`insert into seo.keyword_monitor_command(operation_id,site_id,gsc_property,request_fingerprint,manifest,recorded_result)
            values($1,$2,$3,$4,$5::jsonb,$6::jsonb)`, [operationId, site.id, args.siteUrl, requestFingerprint, JSON.stringify(manifest), JSON.stringify(recordedResult)]);
        const current = await client.query('select query from seo.keyword where site_id=$1 and is_monitored order by query', [site.id]);
        return { operationId, replayed: false, recordedResult, currentMonitoredQueries: current.rows.map(row => row.query) };
    });
}

export async function keywordMonitorHandler(args: MonitorDecision) {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await decideCentralMonitoring(args), null, 2) }] };
}
