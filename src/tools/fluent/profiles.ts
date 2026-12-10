import { getProfile, listProfiles, upsertProfile, deleteProfile } from '../../store/profiles.js';
import { discoverProfiles } from '../../store/discover.js';

/**
 * site_profile edits existing canonical sites only. Discovery is read-only;
 * identity onboarding and target decisions are separate explicit operations.
 */
export async function siteProfileHandler(args: {
    action?: 'list' | 'get' | 'set' | 'delete' | 'discover';
    siteUrl?: string;
    customer?: string;
    ga4PropertyId?: string;
    country?: string;
    language?: string;
    device?: 'mobile' | 'desktop';
    primaryLocation?: string;
    serviceAreas?: string[];
    brandTerms?: string[];
    competitors?: string[];
    trackedQueries?: string[];
    notes?: string;
    active?: boolean;
    includeInactive?: boolean;
}) {
    const action = args.action ?? 'list';
    let payload: unknown;

    switch (action) {
        case 'list':
            payload = await listProfiles(args.includeInactive ?? false);
            break;

        case 'get': {
            if (!args.siteUrl) throw new Error("siteUrl is required for action 'get'.");
            const profile = await getProfile(args.siteUrl);
            payload = profile ?? { error: `No canonical site mapping for ${args.siteUrl}. Onboard the organisation, domain and SEO site before using action 'set'; no identity or archetype is invented.` };
            break;
        }

        case 'set': {
            const { siteUrl, action: _action, includeInactive: _includeInactive, ...fields } = args;
            if (!siteUrl) throw new Error("siteUrl is required for action 'set'.");
            payload = await upsertProfile({ siteUrl, ...fields });
            break;
        }

        case 'delete': {
            if (!args.siteUrl) throw new Error("siteUrl is required for action 'delete'.");
            payload = { siteUrl: args.siteUrl, deleted: await deleteProfile(args.siteUrl) };
            break;
        }

        case 'discover': {
            const discovered = await discoverProfiles();
            payload = {
                discovered: discovered.length,
                created: discovered.filter((d) => d.created).length,
                unmapped: discovered.filter((d) => d.mappingStatus === 'unmapped').map((d) => d.siteUrl),
                onboarding: 'Read-only inventory. Create canonical organisation/domain/site mappings explicitly; no inferred customer, GA4 link or archetype is written.',
                needLocation: discovered.filter((d) => d.mappingStatus === 'mapped' && !d.hasLocation).map((d) => d.siteUrl),
                sites: discovered,
            };
            break;
        }

        default:
            throw new Error(`Unknown action '${action}'.`);
    }

    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}
