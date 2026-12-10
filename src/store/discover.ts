/** Read-only Search Console inventory; canonical onboarding is never inferred. */
import { google } from 'googleapis';
import { listProfiles } from './profiles.js';

export interface DiscoverResult {
    siteUrl: string;
    domain: string;
    ga4PropertyId?: string;
    customer?: string;
    created: boolean;
    hasLocation: boolean;
    mappingStatus: 'mapped' | 'unmapped';
    warning?: string;
}

export async function discoverProfiles(): Promise<DiscoverResult[]> {
    // Check central configuration first, before contacting Google. Errors must
    // propagate, not look like an empty fleet that ought to be provisioned.
    const profiles = await listProfiles(true);
    const existing = new Map(profiles.map(p => [p.siteUrl, p]));
    if (existing.size !== profiles.length) {
        throw new Error('Ambiguous central GSC property mapping: resolve duplicate explicit/fallback property identities before discovery.');
    }
    const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/webmasters.readonly'] });
    const webmasters = google.webmasters({ version: 'v3', auth });
    const { data } = await webmasters.sites.list();
    return (data.siteEntry ?? []).filter(s => !!s.siteUrl).map(s => {
        const siteUrl = s.siteUrl!;
        const profile = existing.get(siteUrl);
        const domain = siteUrl.startsWith('sc-domain:') ? siteUrl.slice(10) : new URL(siteUrl).hostname;
        return {
            siteUrl, domain: profile?.domain ?? domain,
            ga4PropertyId: profile?.ga4PropertyId, customer: profile?.customer,
            created: false, hasLocation: !!profile?.primaryLocation,
            mappingStatus: profile ? 'mapped' as const : 'unmapped' as const,
            warning: profile ? undefined : 'No canonical site mapping. Onboard the organisation, domain and SEO site explicitly; discovery does not create profiles or guess GA4/customer/archetype assignments.',
        };
    });
}
