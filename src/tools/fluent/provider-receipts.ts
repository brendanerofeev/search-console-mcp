import { getDataForSeoReceipt, getDataForSeoRequest } from '../../dataforseo/receipts.js';

/** Readback only: never dispatches, authenticates to the provider, or replaces an id. */
export async function providerReceiptHandler(args: { operationId: string; includeEvidence?: boolean }) {
    const result = await getDataForSeoReceipt(args.operationId);
    const payload = result ? {
        operationId: result.operationId, found: true, receipt: result.receipt,
        ...(args.includeEvidence ? {
            request: await getDataForSeoRequest(args.operationId), envelope: result.envelope,
            responseBase64: result.responseBody && result.responseBody.byteLength <= 65_536
                ? Buffer.from(result.responseBody).toString('base64') : null,
            responseBytes: result.responseBody?.byteLength ?? 0,
            evidenceNote: result.responseBody && result.responseBody.byteLength > 65_536
                ? 'Complete original bytes remain in private canonical storage; inline byte evidence is bounded.' : null,
        } : {}),
    } : { operationId: args.operationId, found: false,
        note: 'No receipt found at this read. This is not permission to replace an uncertain or concurrent operation id.' };
    return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}
