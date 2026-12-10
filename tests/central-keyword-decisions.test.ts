import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/store/central-writer.js', () => ({ centralWrite: vi.fn() }));
import { centralWrite } from '../src/store/central-writer.js';
import { decideCentralKeywords } from '../src/seo/decisions.js';
const write = vi.mocked(centralWrite);
beforeEach(() => vi.clearAllMocks());

describe('canonical keyword decision validation', () => {
    it.each([
        { keywords: [] }, { keywords: [''] }, { keywords: ['bad\0keyword'] },
        { targetPosition: 0 }, { targetPosition: 1.5 }, { priority: 0 }, { priority: 6 },
        { targetPage: 'relative/page' }, { targetPage: 'file:///wrong' },
        { targetPage: 'https://synthetic.example/page', clearTargetPage: true },
        { decision: 'rejected' as const, targetPosition: 5 },
        { decision: 'pending' as const, clearTargetPage: true },
    ])('rejects invalid or contradictory actions before connecting: %j', async overrides => {
        await expect(decideCentralKeywords({ siteUrl: 'sc-domain:synthetic.example', keywords: ['term'], decision: 'targeted', ...overrides })).rejects.toThrow();
        expect(write).not.toHaveBeenCalled();
    });
});
