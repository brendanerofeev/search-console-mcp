/** Retired compatibility entrypoint: native profile writes already use the one store. */
export async function businessProfileSyncHandler() {
    throw new Error('business_profile_sync is retired. Profiles are edited directly in the canonical store; no mirror, provider request or database write was started.');
}
