import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { syncRunHandler } from '../src/tools/fluent/tracking.js';
import { rankBackfillHandler } from '../src/tools/fluent/backfill.js';
import { businessProfileSyncHandler } from '../src/tools/fluent/business-profile-sync.js';
import { getConnectionString, getPool, ensureSchema, query } from '../src/store/db.js';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** Every source file under src/, so removal claims are proved by the tree, not by memory. */
function sourceFiles(dir = join(ROOT, 'src')): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return entry.isFile() && entry.name.endsWith('.ts') ? [full] : [];
    });
}

describe('old collector/mirror entrypoints are unconditionally retired', () => {
    for (const central of [
        undefined,
        'postgres://127.0.0.1:1/invalid_central',
        'postgres://127.0.0.1:55462/seo_consolidation_dev'
    ]) {
        it(`rejects before any dependency with central=${central ?? 'absent'}`, async () => {
            vi.stubEnv('SEO_DATABASE_URL', central);
            vi.stubEnv('DATABASE_URL', 'postgres://127.0.0.1:1/retired_database');
            await expect(syncRunHandler({})).rejects.toThrow('sync_run is retired');
            await expect(rankBackfillHandler({ siteUrl: 'sc-domain:synthetic.example' })).rejects.toThrow(
                'rank_backfill is retired'
            );
            await expect(businessProfileSyncHandler()).rejects.toThrow('business_profile_sync is retired');
        });
    }
});

describe('the legacy store and its sync/backfill collectors are deleted, not dormant', () => {
    // Removing these files also removes the audit's latent hazard: backfill.ts
    // spent one real Google URL-Inspection call before failing on the dead store.
    for (const gone of [
        'src/store/sync.ts',
        'src/store/backfill.ts',
        'src/sync/business-profile-sync.ts',
        'src/sync/run-business-profile-sync.ts',
        'src/sync/tts-data-client.ts',
        'docker-compose.dev.yml'
    ]) {
        it(`no longer ships ${gone}`, () => {
            expect(existsSync(join(ROOT, gone)), `${gone} must be deleted`).toBe(false);
        });
    }

    it('removes the development database/sync scripts that ran them', () => {
        const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
            scripts?: Record<string, string>;
        };
        for (const script of ['dev:db', 'dev:db:stop', 'dev:sync']) {
            expect(manifest.scripts?.[script], `${script} must be gone`).toBeUndefined();
        }
    });

    it('has no src/ file importing the retired store module', () => {
        const offenders = sourceFiles()
            .filter((file) => !file.endsWith(join('src', 'store', 'db.ts')))
            .filter((file) => /from ['"][^'"]*store\/db\.js['"]|from ['"]\.\/db\.js['"]/.test(readFileSync(file, 'utf8')))
            .map((file) => file.slice(ROOT.length + 1));
        expect(offenders, 'any surviving importer of store/db.js would resurrect the second store').toEqual([]);
    });

    it('keeps store/db.ts as a tombstone that refuses every storage call', async () => {
        expect(() => getConnectionString()).toThrow('Legacy SEO storage is disabled permanently');
        expect(() => getPool()).toThrow('Legacy SEO storage is disabled permanently');
        expect(() => ensureSchema()).toThrow('Legacy SEO storage is disabled permanently');
        await expect(query('select 1')).rejects.toThrow('Legacy SEO storage is disabled permanently');
    });
});
