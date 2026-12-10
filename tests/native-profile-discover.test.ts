import { beforeEach, describe, expect, it, vi } from 'vitest';
const { inventory, profiles, writer } = vi.hoisted(() => ({ inventory: vi.fn(), profiles: vi.fn(), writer: vi.fn() }));
vi.mock('googleapis', () => ({ google: {
    auth: { GoogleAuth: class {} }, webmasters: () => ({ sites: { list: inventory } }),
} }));
vi.mock('../src/store/profiles.js', () => ({ listProfiles: profiles, upsertProfile: writer }));
import { discoverProfiles } from '../src/store/discover.js';
beforeEach(() => {
    vi.clearAllMocks();
    profiles.mockResolvedValue([{ siteUrl: 'sc-domain:mapped.example', domain: 'mapped.example', customer: 'Canonical identity', ga4PropertyId: 'existing', primaryLocation: 'Wellington' }]);
    inventory.mockResolvedValue({ data: { siteEntry: [{ siteUrl: 'sc-domain:mapped.example' }, { siteUrl: 'https://unknown.example/path/' }] } });
});
describe('canonical profile discovery inventory', () => {
    it('reports mapped and unmapped properties without writing identities or GA4 guesses', async () => {
        expect(await discoverProfiles()).toEqual([
            { siteUrl: 'sc-domain:mapped.example', domain: 'mapped.example', customer: 'Canonical identity', ga4PropertyId: 'existing', created: false, hasLocation: true, mappingStatus: 'mapped', warning: undefined },
            { siteUrl: 'https://unknown.example/path/', domain: 'unknown.example', customer: undefined, ga4PropertyId: undefined, created: false, hasLocation: false, mappingStatus: 'unmapped', warning: expect.stringContaining('Onboard') },
        ]);
        expect(writer).not.toHaveBeenCalled();
    });
    it.each(['duplicate explicit properties', 'explicit property/fallback collision'])('rejects %s before Google access', async () => {
        profiles.mockResolvedValue([
            { siteUrl: 'sc-domain:duplicate.example', domain: 'one.example', customer: 'One' },
            { siteUrl: 'sc-domain:duplicate.example', domain: 'two.example', customer: 'Two' },
        ]);
        await expect(discoverProfiles()).rejects.toThrow('Ambiguous central GSC');
        expect(inventory).not.toHaveBeenCalled();
        expect(writer).not.toHaveBeenCalled();
    });
    it('propagates central failure before any network read', async () => {
        profiles.mockRejectedValue(new Error('central unavailable'));
        await expect(discoverProfiles()).rejects.toThrow('central unavailable');
        expect(inventory).not.toHaveBeenCalled();
    });
    it('propagates Google failure, never treating it as an empty fleet', async () => {
        inventory.mockRejectedValue(new Error('Google auth unavailable'));
        await expect(discoverProfiles()).rejects.toThrow('Google auth unavailable');
    });
});
