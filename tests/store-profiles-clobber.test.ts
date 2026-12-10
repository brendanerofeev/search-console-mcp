/** Regression: omission cannot become empty facts after a missing/stale read. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { query, centralRead } = vi.hoisted(() => ({ query: vi.fn(), centralRead: vi.fn() }));
vi.mock('../src/store/central.js', () => ({ centralQuery: centralRead }));
vi.mock('../src/store/central-writer.js', () => ({ centralWrite: (work: any) => work({ query }) }));
import { upsertProfile } from '../src/store/profiles.js';
const row = {
    id: 'synthetic-id', gsc_property: 'sc-domain:example.com', canonical_domain: 'example.com',
    customer: 'Example', services: ['Human confirmed service'], status: 'active',
    created_at: new Date(), updated_at: new Date(),
};
beforeEach(() => {
    query.mockReset().mockImplementation(async (sql: string) => ({ rows: sql.startsWith('SELECT') ? [row] : [] }));
    centralRead.mockReset().mockResolvedValue([row]);
});
describe('native profile edits preserve omitted facts in SQL', () => {
    it('updates only the supplied operational field, never a read-merged business snapshot', async () => {
        await upsertProfile({ siteUrl: 'sc-domain:example.com', ga4PropertyId: '999' });
        const writes = query.mock.calls.filter(([sql]) => /^(UPDATE|INSERT)/.test(sql));
        expect(writes.map(([sql]) => sql).join('\n')).not.toContain('business_profile');
        expect(writes.map(([sql]) => sql).join('\n')).not.toContain('services=');
        expect(writes).toContainEqual(['UPDATE seo.site SET ga4_property=$2 WHERE id=$1', ['synthetic-id', '999']]);
    });
    it('still permits explicit empty arrays without touching omitted fields', async () => {
        await upsertProfile({ siteUrl: 'sc-domain:example.com', services: [] });
        expect(query.mock.calls).toContainEqual(['UPDATE seo.business_profile SET services=$2 WHERE site_id=$1', ['synthetic-id', []]]);
        expect(query.mock.calls.map(([sql]) => sql).join('\n')).not.toContain('audiences=');
    });
    it('missing mapping refuses all updates instead of merging an empty read', async () => {
        query.mockResolvedValue({ rows: [] });
        await expect(upsertProfile({ siteUrl: 'sc-domain:example.com', ga4PropertyId: '999' })).rejects.toThrow('No unique central site mapping');
        expect(query.mock.calls.some(([sql]) => /^(UPDATE|INSERT)/.test(sql))).toBe(false);
    });
});
describe('discovery is read-only', () => {
    it('cannot reach the profile writer or legacy database', () => {
        const source = readFileSync(new URL('../src/store/discover.ts', import.meta.url), 'utf8');
        expect(source).not.toContain('upsertProfile');
        expect(source).not.toContain("from './db.js'");
        expect(source).toContain("mappingStatus: profile ? 'mapped'");
    });
});
