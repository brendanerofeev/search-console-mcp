/** Thin forwarding tools: competitor resolution belongs after the library's root replay lookup. */
import { backlinkReport, linkGap, linkProspects } from '../../dataforseo/backlinks.js';

function requiredOperationId(value: string | undefined): string {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
        throw new Error('A caller-supplied stable UUID operationId is required');
    return value;
}
const text = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] });

export async function backlinkReportHandler(args: {
    siteUrl: string; competitors?: string[]; operationId: string;
}) {
    const operationId = requiredOperationId(args.operationId);
    return text(await backlinkReport(args.siteUrl, args.competitors ?? [], { operationId }));
}

export async function linkGapHandler(args: {
    siteUrl: string; competitors?: string[]; limit?: number; operationId: string;
}) {
    const operationId = requiredOperationId(args.operationId);
    return text(await linkGap(args.siteUrl, args.competitors ?? [], args.limit ?? 40, { operationId }));
}

export async function linkProspectsHandler(args: {
    siteUrl: string; competitors?: string[]; perCompetitor?: number; limit?: number;
    maxSpamScore?: number; operationId: string;
}) {
    const operationId = requiredOperationId(args.operationId);
    return text(await linkProspects(args.siteUrl, args.competitors ?? [], {
        operationId, perCompetitor: args.perCompetitor, limit: args.limit, maxSpamScore: args.maxSpamScore,
    }));
}
