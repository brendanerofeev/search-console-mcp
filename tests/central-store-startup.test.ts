import { describe, expect, it } from 'vitest';
import { centralStoreFailureAction } from '../src/store/central-startup.js';

describe('startup policy for an unreachable central store', () => {
    it('refuses to start under NODE_ENV=production', () => {
        expect(centralStoreFailureAction('production')).toBe('refuse');
    });

    it('warns everywhere else, so local work is not blocked by a cold store', () => {
        expect(centralStoreFailureAction('development')).toBe('warn');
        expect(centralStoreFailureAction('test')).toBe('warn');
        expect(centralStoreFailureAction(undefined)).toBe('warn');
    });
});
