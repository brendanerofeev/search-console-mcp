import { centralQuery } from './central.js';
import { centralWrite } from './central-writer.js';

export interface SiteProfile {
    siteUrl: string;
    customer?: string;
    domain: string;
    ga4PropertyId?: string;
    /** Empty means not configured, never an implicit market default. */
    country: string;
    language: string;
    device: 'mobile' | 'desktop' | undefined;
    primaryLocation?: string;
    serviceAreas: string[];
    brandTerms: string[];
    competitors: string[];
    /** Read projection of seo.keyword WHERE is_target, not an editable target list. */
    trackedQueries: string[];
    /** Read-only programme scope and separate brand visibility, not approved SEO goals. */
    measurementMode?: 'full' | 'brand-monitoring';
    monitoredQueries?: string[];
    notes?: string;
    description?: string;
    services: string[];
    audiences: string[];
    goals?: string;
    exclusions: string[];
    businessTerms: string[];
    profileNotes?: string;
    profileReviewedAt?: string;
    profileReviewProvenance?: Record<string, unknown>;
    active: boolean;
    createdAt: string;
    updatedAt: string;
}

export type SiteProfileInput = Partial<Omit<SiteProfile, 'siteUrl' | 'createdAt' | 'updatedAt'>> & {
    siteUrl: string;
};

const projection = `SELECT s.*, d.name AS canonical_domain, o.name AS customer,
    b.summary, b.services, b.audiences, b.goals, b.exclusions, b.business_terms,
    b.profile_notes, b.reviewed_at::text, b.reviewed_by, b.synced_at::text, b.reviewed_at_original, b.review_provenance,
    COALESCE((SELECT array_agg(c.domain ORDER BY c.domain) FROM seo.competitor c
        WHERE c.site_id=s.id AND c.active), '{}') AS competitors,
    COALESCE((SELECT array_agg(k.query ORDER BY k.query) FROM seo.keyword k
        WHERE k.site_id=s.id AND k.is_target), '{}') AS tracked_queries,
    COALESCE((SELECT array_agg(k.query ORDER BY k.query) FROM seo.keyword k
        WHERE k.site_id=s.id AND k.is_monitored), '{}') AS monitored_queries
    FROM seo.site s
    JOIN core.domains d ON d.id=s.domain_id
    JOIN core.organisations o ON o.id=d.organisation_id
    LEFT JOIN seo.business_profile b ON b.site_id=s.id`;
const identity = `(s.gsc_property=$1 OR (s.gsc_property IS NULL AND 'sc-domain:' || d.name=$1))`;

function rowToProfile(r: Record<string, any>): SiteProfile {
    // A later date-only native review must not inherit an older imported instant.
    const originalStillCurrent = r.reviewed_at_original?.slice(0, 10) === r.reviewed_at
        && r.review_provenance?.reviewedBy === r.reviewed_by;
    return {
        siteUrl: r.gsc_property ?? `sc-domain:${r.canonical_domain}`,
        customer: r.customer, domain: r.canonical_domain, ga4PropertyId: r.ga4_property ?? undefined,
        country: r.country ?? '', language: r.language ?? '', device: r.device ?? undefined,
        primaryLocation: r.primary_location ?? undefined, serviceAreas: r.service_areas,
        brandTerms: r.brand_terms, competitors: r.competitors, trackedQueries: r.tracked_queries,
        measurementMode: r.measurement_mode ?? 'full', monitoredQueries: r.monitored_queries ?? [],
        notes: r.notes ?? undefined, description: r.summary ?? undefined,
        services: r.services ?? [], audiences: r.audiences ?? [], goals: r.goals ?? undefined,
        exclusions: r.exclusions ?? [], businessTerms: r.business_terms ?? [],
        profileNotes: r.profile_notes ?? undefined,
        profileReviewedAt: (originalStillCurrent ? r.reviewed_at_original : r.reviewed_at) ?? undefined,
        profileReviewProvenance: (originalStillCurrent ? r.review_provenance : undefined) ?? (r.reviewed_at ? {
            source: 'central-business-profile', reviewedBy: r.reviewed_by ?? null,
            syncedAt: r.synced_at ?? null, precision: 'date',
        } : undefined),
        active: r.status === 'active',
        createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
    };
}

export async function getProfile(siteUrl: string): Promise<SiteProfile | undefined> {
    const rows = await centralQuery(`${projection} WHERE ${identity}`, [siteUrl]);
    if (rows.length > 1) throw new Error(`Ambiguous central site mapping for ${siteUrl}`);
    return rows[0] ? rowToProfile(rows[0]) : undefined;
}

export async function listProfiles(includeInactive = false): Promise<SiteProfile[]> {
    return (await centralQuery(`${projection} ${includeInactive ? '' : "WHERE s.status='active'"}
        ORDER BY (s.status='active') DESC, o.name, d.name`)).map(rowToProfile);
}

/** Explicit user edits only. Omitted/undefined/null retains facts; [] and '' clear. */
export async function upsertProfile(input: SiteProfileInput): Promise<SiteProfile> {
    if (input.measurementMode !== undefined || input.monitoredQueries !== undefined) {
        throw new Error('Programme scope and monitoredQueries are read-only here: use explicit programme configuration and brand-monitor decisions; never infer an SEO programme from profile edits.');
    }
    if (input.trackedQueries !== undefined) {
        throw new Error('trackedQueries is read-only: use canonical keyword decisions; legacy terms cannot become operational targets through profile editing.');
    }
    if (input.profileReviewProvenance !== undefined) {
        throw new Error('Review provenance is assigned by the explicit editing surface, not caller-supplied.');
    }
    await centralWrite(async (client) => {
        const result = await client.query(`${projection} WHERE ${identity} FOR UPDATE OF s`, [input.siteUrl]);
        if (result.rows.length !== 1) throw new Error(`No unique central site mapping for ${input.siteUrl}. Onboard the canonical organisation, domain and site first; no identity or archetype is invented.`);
        const row = result.rows[0];
        if ((input.customer !== undefined && input.customer !== row.customer) ||
            (input.domain !== undefined && input.domain !== row.canonical_domain)) {
            throw new Error('Customer/domain identity changes require canonical onboarding, not profile editing.');
        }
        // Row lock serialises profile edits. Build only supplied assignments, so no
        // read/merge/default sequence can overwrite omitted or explicitly empty facts.
        const siteFields: Record<string, string> = {
            ga4PropertyId: 'ga4_property', country: 'country', language: 'language', device: 'device',
            primaryLocation: 'primary_location', serviceAreas: 'service_areas', brandTerms: 'brand_terms', notes: 'notes',
        };
        const businessFields: Record<string, string> = {
            description: 'summary', services: 'services', audiences: 'audiences', goals: 'goals',
            exclusions: 'exclusions', businessTerms: 'business_terms', profileNotes: 'profile_notes',
        };
        const update = async (table: string, fields: Record<string, string>, key: string) => {
            const values: unknown[] = [row.id];
            const sets: string[] = [];
            for (const [name, column] of Object.entries(fields)) {
                const value = input[name as keyof SiteProfileInput];
                if (value === undefined || value === null) continue;
                values.push(value);
                sets.push(`${column}=$${values.length}`);
            }
            if (sets.length) await client.query(`UPDATE seo.${table} SET ${sets.join(',')} WHERE ${key}=$1`, values);
        };
        await update('site', siteFields, 'id');
        if (input.active != null) {
            // Do not revive archived sites by accident; this API cannot archive/delete.
            if (row.status === 'archived') throw new Error('Archived sites require explicit canonical lifecycle management.');
            await client.query('UPDATE seo.site SET status=$2 WHERE id=$1', [row.id, input.active ? 'active' : 'paused']);
        }
        const hasBusinessEdit = Object.keys(businessFields).some(k => input[k as keyof SiteProfileInput] != null)
            || input.profileReviewedAt != null;
        if (hasBusinessEdit) {
            await client.query('INSERT INTO seo.business_profile(site_id) VALUES($1) ON CONFLICT DO NOTHING', [row.id]);
            await update('business_profile', businessFields, 'site_id');
        }
        if (input.profileReviewedAt != null) {
            if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(input.profileReviewedAt)) {
                throw new Error('profileReviewedAt requires an evidenced ISO date or timestamp with timezone.');
            }
            await client.query(`UPDATE seo.business_profile SET reviewed_at=$2::text::date,
                reviewed_at_original=$2::text, reviewed_by='mcp-explicit-profile-edit',
                review_provenance=$3::jsonb WHERE site_id=$1`,
                [row.id, input.profileReviewedAt, JSON.stringify({ source: 'mcp-explicit-profile-edit', reviewedBy: 'mcp-explicit-profile-edit', originalReviewedAt: input.profileReviewedAt })]);
        }
        if (input.competitors != null) {
            if (input.competitors.some(d => !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d))) {
                throw new Error('Competitors must be canonical lowercase domains, not URLs.');
            }
            await client.query('UPDATE seo.competitor SET active=false WHERE site_id=$1', [row.id]);
            for (const domain of new Set(input.competitors)) {
                await client.query(`INSERT INTO seo.competitor(site_id,domain,discovered_via,active)
                    VALUES($1,$2,'manual',true) ON CONFLICT(site_id,domain) DO UPDATE SET active=true`, [row.id, domain]);
            }
        }
        await client.query('UPDATE seo.site SET updated_at=now() WHERE id=$1', [row.id]);
    });
    return (await getProfile(input.siteUrl))!;
}

export async function deleteProfile(_siteUrl: string): Promise<boolean> {
    throw new Error('Central profiles share canonical site identity and measurement history: deletion is disabled. Use canonical pause/archive lifecycle management instead.');
}

export async function resolveSerpSettings(
    siteUrl: string,
    overrides: { location?: string; country?: string; language?: string; device?: 'mobile' | 'desktop' } = {}
): Promise<{ location?: string; country: string; language: string; device: 'mobile' | 'desktop'; profileFound: boolean }> {
    const profile = await getProfile(siteUrl); // Store failures must propagate, never become defaults.
    const country = overrides.country ?? profile?.country;
    const language = overrides.language ?? profile?.language;
    const device = overrides.device ?? profile?.device;
    if (!country || !language || !device) {
        throw new Error(`Explicit country, language and device are required for ${siteUrl}; configure the central profile or provide per-call settings.`);
    }
    return { location: overrides.location ?? profile?.primaryLocation, country, language, device, profileFound: !!profile };
}
