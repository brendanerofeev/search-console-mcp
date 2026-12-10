import { beforeEach, describe, expect, it, vi } from 'vitest';
const core = vi.hoisted(() => ({ receipt: vi.fn(), request: vi.fn() }));
vi.mock('../src/dataforseo/receipts.js', () => ({ getDataForSeoReceipt: core.receipt, getDataForSeoRequest: core.request }));
import { providerReceiptHandler } from '../src/tools/fluent/provider-receipts.js';
const operationId = '11111111-1111-4111-8111-111111111111';
const read = async (includeEvidence?: boolean) => JSON.parse((await providerReceiptHandler({ operationId, includeEvidence })).content[0].text);
beforeEach(() => vi.resetAllMocks());
describe('receipt readback tool never initiates another provider call', () => {
    it('omits private raw evidence by default, preserving exact reported costs/status', async () => {
        core.receipt.mockResolvedValue({ operationId, receipt: { status: 'uncertain', costUsdExact: '0.000025' }, envelope: { private: true }, responseBody: new Uint8Array([123, 125]) });
        expect(await read()).toEqual({ operationId, found: true, receipt: { status: 'uncertain', costUsdExact: '0.000025' } });
        expect(core.request).not.toHaveBeenCalled();
    });
    it('returns exact bounded byte evidence only when explicitly requested', async () => {
        core.receipt.mockResolvedValue({ operationId, receipt: { status: 'succeeded' }, envelope: {}, responseBody: new Uint8Array([123, 125]) });
        core.request.mockResolvedValue({ operationId, task: { keyword: 'synthetic' } });
        expect(await read(true)).toMatchObject({ responseBase64: 'e30=', responseBytes: 2, request: { task: { keyword: 'synthetic' } } });
        core.receipt.mockResolvedValue({ operationId, receipt: {}, envelope: null, responseBody: new Uint8Array(65537) });
        expect(await read(true)).toMatchObject({ responseBase64: null, responseBytes: 65537, evidenceNote: expect.stringContaining('private canonical storage') });
    });
    it('does not treat missing evidence as permission for a replacement operation', async () => {
        core.receipt.mockResolvedValue(null);
        expect(await read()).toMatchObject({ found: false, note: expect.stringContaining('not permission') });
        expect(core.request).not.toHaveBeenCalled();
    });
});
