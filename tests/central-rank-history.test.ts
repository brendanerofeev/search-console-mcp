import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/store/central.js', () => ({ centralQuery: vi.fn() }));
vi.mock('../src/store/db.js', () => ({ query: vi.fn(() => { throw new Error('Legacy database must not be read'); }) }));

import { centralQuery } from '../src/store/central.js';
import { query as legacyQuery } from '../src/store/db.js';
import { readCentralRankHistory } from '../src/seo/history.js';
import { rankHistoryHandler } from '../src/tools/fluent/tracking.js';

const read = vi.mocked(centralQuery);

beforeEach(() => vi.clearAllMocks());

describe('central query-page history', () => {
    it('preserves the tool series envelope and labels its measurement grain', async () => {
        read.mockResolvedValue([
            { date: '2026-11-01', clicks: '2', impressions: '100', position: '30', captured_at: '2026-12-01T00:00:00Z' },
            { date: '2026-11-04', clicks: '4', impressions: '50', position: '12.5', captured_at: '2026-12-02T00:00:00Z' },
        ]);
        const result = JSON.parse((await rankHistoryHandler({ siteUrl: 'sc-domain:example.test', query: 'service', days: 90 })).content[0].text);
        expect(result).toMatchObject({
            siteUrl: 'sc-domain:example.test', query: 'service', points: 2, movement: 17.5,
            measurement: { store: 'tts-data', grain: 'date-query-page', snapshotCapturedAt: '2026-12-02T00:00:00Z' },
        });
        expect(result.series.map((row: { date: string }) => row.date)).toEqual(['2026-11-01', '2026-11-04']);
        expect(legacyQuery).not.toHaveBeenCalled();
        const [sql, params] = read.mock.calls[0];
        expect(sql).toContain('seo.obs_search_performance_query_page_latest');
        expect(sql).toContain('sum(position * impressions) / nullif(sum(impressions), 0)');
        expect(params).toEqual(['sc-domain:example.test', 'service', 90]);
    });

    it('filters exact URL-prefix property and page without normalising either identity', async () => {
        read.mockResolvedValue([]);
        const property = 'https://example.test/branch/';
        const page = 'https://example.test/branch/service?x=1';
        const result = await readCentralRankHistory({ siteUrl: property, query: "service' OR true --", page });
        expect(result).toMatchObject({ points: 0, movement: null, from: null, to: null });
        expect(read.mock.calls[0][1]).toEqual([property, "service' OR true --", 90, page]);
        expect(read.mock.calls[0][0]).not.toContain("service' OR true");
    });

    it('preserves undefined position for zero-impression observations', async () => {
        read.mockResolvedValue([{ date: '2026-12-01', clicks: '0', impressions: '0', position: null, captured_at: '2026-12-02T00:00:00Z' }]);
        const result = await readCentralRankHistory({ siteUrl: 'sc-domain:example.test', query: 'service' });
        expect(result).toMatchObject({ movement: null, series: [{ date: '2026-12-01', clicks: 0, impressions: 0, position: null }] });
    });

    it('compares only observed halves and preserves climber/faller signs', async () => {
        read.mockResolvedValue([
            { query: 'fall', impr_before: '20', impr_after: '30', pos_before: '10', pos_after: '25' },
            { query: 'climb', impr_before: '20', impr_after: '40', pos_before: '30', pos_after: '12' },
            { query: 'same', impr_before: '10', impr_after: '10', pos_before: '15', pos_after: '15' },
        ]);
        const result = await readCentralRankHistory({ siteUrl: 'sc-domain:example.test', mode: 'movers' });
        expect(result).toMatchObject({
            climbers: [{ query: 'climb', movement: 18, impressions: 60 }],
            fallers: [{ query: 'fall', movement: -15, impressions: 50 }],
        });
        expect(read.mock.calls[0][0]).toContain('min(observed_at) + ((max(observed_at) - min(observed_at)) / 2)');
    });

    it('fails closed on central-store errors, with no legacy fallback', async () => {
        read.mockRejectedValue(new Error('central unavailable'));
        await expect(rankHistoryHandler({ siteUrl: 'sc-domain:example.test', query: 'service' })).rejects.toThrow('central unavailable');
        expect(legacyQuery).not.toHaveBeenCalled();
    });

    it.each([
        { days: 0 }, { days: NaN }, { days: 1.5 }, { limit: 0 }, { minImpressions: -1 }, { minImpressions: Infinity },
    ])('rejects invalid numeric options before database access: %j', async options => {
        await expect(readCentralRankHistory({ siteUrl: 'sc-domain:example.test', query: 'service', ...options })).rejects.toThrow();
        expect(read).not.toHaveBeenCalled();
    });

    it('does not silently ignore page filters in movers mode', async () => {
        await expect(readCentralRankHistory({ siteUrl: 'sc-domain:example.test', mode: 'movers', page: 'https://example.test/service' })).rejects.toThrow('page filtering requires series mode');
        expect(read).not.toHaveBeenCalled();
    });
});
