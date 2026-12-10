import pg from 'pg';

let pool: pg.Pool | null = null;

/** Central SEO reads never fall back to the retiring database or create schema. */
export function getCentralConnectionString(): string {
    const url = process.env.SEO_DATABASE_URL;
    if (!url) {
        throw new Error('SEO_DATABASE_URL is required for the central SEO measurement store. No legacy fallback is used.');
    }
    return url;
}

export async function centralQuery<T extends pg.QueryResultRow = pg.QueryResultRow>(
    sql: string,
    params: unknown[] = []
): Promise<T[]> {
    if (!pool) {
        pool = new pg.Pool({
            connectionString: getCentralConnectionString(),
            max: 5,
            connectionTimeoutMillis: 10_000,
            idleTimeoutMillis: 30_000,
            // This consumer is read-only even if misconfigured with a wider database role.
            options: '-c default_transaction_read_only=on',
        });
        pool.on('error', () => console.error('[central SEO store] idle connection failed'));
    }
    const result = await pool.query<T>(sql, params);
    return result.rows;
}

export async function closeCentralPool(): Promise<void> {
    const closing = pool;
    pool = null;
    if (closing) await closing.end();
}
