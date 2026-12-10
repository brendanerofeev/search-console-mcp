/**
 * Startup policy for the single central measurement store.
 *
 * WHY: consolidated mode has no legacy fallback — if the central store cannot be
 * reached, every measurement read answers from nothing while the process looks
 * healthy. Development can afford to warn and keep going; a production server
 * cannot, so it refuses to start, matching the existing MCP_AUTH_TOKEN contract.
 */
export type StorageFailureAction = 'refuse' | 'warn';

export function centralStoreFailureAction(nodeEnv: string | undefined): StorageFailureAction {
    return nodeEnv === 'production' ? 'refuse' : 'warn';
}
