import pg from 'pg';
import { getCentralConnectionString } from './central.js';

let pool: pg.Pool | undefined;

/** Explicit canonical commands/receipt adapters only; normal reads use central.ts. No DDL. */
export async function centralWrite<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    if (!pool) {
        pool = new pg.Pool({
            connectionString: getCentralConnectionString(), max: 3,
            connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000,
            options: '-c default_transaction_read_only=on',
        });
        pool.on('error', () => console.error('[central SEO writer] idle connection failed'));
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ WRITE');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

export async function closeCentralWriter(): Promise<void> {
    const closing = pool;
    pool = undefined;
    if (closing) await closing.end();
}
