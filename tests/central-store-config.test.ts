import { afterEach, describe, expect, it, vi } from 'vitest';

const pgState = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), construct: vi.fn() }));
vi.mock('pg', () => ({ default: { Pool: class {
    constructor(options: unknown) { pgState.construct(options); }
    query = pgState.query;
    end = pgState.end;
    on = vi.fn();
} } }));

import { centralQuery, closeCentralPool, getCentralConnectionString } from '../src/store/central.js';
import { getConnectionString as legacyConnectionString, getPool as legacyPool, ensureSchema as legacySchema, query as legacyQuery } from '../src/store/db.js';

afterEach(async () => { await closeCentralPool(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('single central measurement connection', () => {
    it('requires an explicit central URL even when the retiring database is configured', () => {
        vi.stubEnv('SEO_DATABASE_URL', '');
        vi.stubEnv('DATABASE_URL', 'postgres://old.invalid/retired');
        expect(() => getCentralConnectionString()).toThrow('No legacy fallback');
        expect(pgState.construct).not.toHaveBeenCalled();
    });

    it('blocks the retiring database when central mode is selected, even if both URLs remain configured', () => {
        vi.stubEnv('SEO_DATABASE_URL', 'postgres://127.0.0.1:55491/synthetic');
        vi.stubEnv('DATABASE_URL', 'postgres://old.invalid/retired');
        expect(() => legacyConnectionString()).toThrow('Legacy SEO storage is disabled');
        expect(pgState.construct).not.toHaveBeenCalled();
    });

    it('cannot revive legacy storage or DDL by omitting the central URL', async () => {
        vi.stubEnv('SEO_DATABASE_URL', '');
        vi.stubEnv('DATABASE_URL', 'postgres://old.invalid/retired');
        expect(() => legacyConnectionString()).toThrow('Legacy SEO storage is disabled');
        expect(() => legacyPool()).toThrow('Legacy SEO storage is disabled');
        expect(() => legacySchema()).toThrow('Legacy SEO storage is disabled');
        await expect(legacyQuery('select 1')).rejects.toThrow('Legacy SEO storage is disabled');
        expect(pgState.construct).not.toHaveBeenCalled();
        expect(pgState.query).not.toHaveBeenCalled();
    });

    it('connects read-only without any schema initialisation', async () => {
        vi.stubEnv('SEO_DATABASE_URL', 'postgres://127.0.0.1:55491/synthetic');
        pgState.query.mockResolvedValue({ rows: [{ value: 1 }] });
        await expect(centralQuery('select $1 as value', [1])).resolves.toEqual([{ value: 1 }]);
        expect(pgState.construct).toHaveBeenCalledWith(expect.objectContaining({
            connectionString: 'postgres://127.0.0.1:55491/synthetic',
            options: '-c default_transaction_read_only=on',
        }));
        expect(pgState.query).toHaveBeenCalledExactlyOnceWith('select $1 as value', [1]);
    });
});
