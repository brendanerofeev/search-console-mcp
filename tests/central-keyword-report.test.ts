import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/store/central.js', () => ({ centralQuery: vi.fn() }));
vi.mock('../src/store/db.js', () => ({ query: vi.fn(() => { throw new Error('Retired database must not be read'); }) }));
vi.mock('../src/store/profiles.js', () => ({ getProfile: vi.fn(async () => ({ customer: 'Synthetic', services: [], audiences: [], exclusions: [], businessTerms: [], brandTerms: [], serviceAreas: [] })) }));
vi.mock('../src/seo/candidates.js', () => ({
    mineCandidates: vi.fn(async () => ['active term', 'rejected term', 'unreviewed term'].map(query => ({ query, score: 50, impressions: 20, position: 12, clickUpside: 0, opportunity: 'striking_distance', page: 'https://synthetic.example/page', reason: 'Synthetic measurement' }))),
    archiveSpan: vi.fn(async () => ({ daysHeld: 90, spanDays: 90, gapDays: 0, from: '2026-01-01', to: '2026-03-31' })),
    archiveNotes: () => [],
}));
import { centralQuery } from '../src/store/central.js';
import { query as legacyQuery } from '../src/store/db.js';
import { buildKeywordReport } from '../src/seo/aggregate.js';

beforeEach(() => { vi.clearAllMocks(); vi.mocked(centralQuery).mockResolvedValue([{ keyword: 'active term', status: 'targeted' }, { keyword: 'rejected term', status: 'rejected' }]); });

describe('central keyword report is derived, never another decision cache', () => {
    it('preserves current decisions even when explicitly read-only', async () => {
        const report = await buildKeywordReport({ siteUrl: 'sc-domain:synthetic.example', persist: false });
        expect(Object.fromEntries(report.keywords.map(row => [row.keyword, row.status]))).toEqual({
            'active term': 'targeted', 'rejected term': 'rejected', 'unreviewed term': 'pending',
        });
        expect(legacyQuery).not.toHaveBeenCalled();
        expect(centralQuery).toHaveBeenCalledTimes(1);
        expect(vi.mocked(centralQuery).mock.calls[0][0]).toContain('seo.keyword_decision_event');
    });

    it('does not write a shadow cache when a legacy caller supplies persist:true', async () => {
        const report = await buildKeywordReport({ siteUrl: 'sc-domain:synthetic.example', persist: true });
        expect(report.notes.some(note => note.includes('does not write a duplicate candidate cache'))).toBe(true);
        expect(legacyQuery).not.toHaveBeenCalled();
        expect(vi.mocked(centralQuery).mock.calls.every(([sql]) => !/\b(insert|update|delete|create)\b/i.test(sql))).toBe(true);
    });
});
