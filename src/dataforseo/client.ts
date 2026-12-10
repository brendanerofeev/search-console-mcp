/** DataForSEO tools are ingress to the single central store, not a legacy cache. */
import {
  executeDataForSeoRequest,
  ProviderRequestUncertainError,
  type ProviderContext,
} from "./receipts.js";
export { ProviderRequestUncertainError } from "./receipts.js";

const BASE = "https://api.dataforseo.com/v3";
export class DataForSeoError extends Error {
  readonly retryable = false;
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly operationId?: string,
  ) {
    super(message);
    this.name = "DataForSeoError";
  }
}
function auth(): string {
  const login = process.env.DATAFORSEO_LOGIN,
    password = process.env.DATAFORSEO_PASSWORD;
  if (!login || !password)
    throw new DataForSeoError(
      "DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD are required. No provider request was sent.",
    );
  return "Basic " + Buffer.from(`${login}:${password}`).toString("base64");
}
export interface CallResult<T> {
  result: T;
  /** Compatibility display only. Canonical accounting uses costUsdExact. */
  cost: number;
  costUsdExact: string;
  operationId: string;
  replayed: boolean;
  providerTaskId: string | null;
}
/** A stable caller-known id is mandatory. Unported paid wrappers remain guarded. */
export async function call<T = unknown>(
  endpoint: string,
  task: Record<string, unknown>,
  opts: {
    operationId?: string;
    context?: ProviderContext;
    siteUrl?: string;
  } = {},
): Promise<CallResult<T>> {
  if (!opts.operationId || !opts.context)
    throw new DataForSeoError(
      "Paid tools require a caller-known stable operationId and explicit global-research or canonical site context. Unported routes are disabled; no request was sent.",
    );
  if (
    opts.siteUrl &&
    (opts.context.kind !== "site" || opts.siteUrl !== opts.context.siteUrl)
  )
    throw new DataForSeoError(
      "Legacy siteUrl does not identify the explicit canonical owner context. No request was sent.",
    );
  // New dispatch credentials are checked before intent. Replays need no
  // provider credentials, and headers never enter stored receipts.
  let authorization: string | undefined;
  const answer = await executeDataForSeoRequest(
    { operationId: opts.operationId, endpoint, task, context: opts.context },
    {
      beforeIntent: () => {
        authorization = auth();
      },
      transport: async (dispatch) => {
        const response = await fetch(`${BASE}${dispatch.endpoint}`, {
          method: "POST",
          headers: {
            Authorization: authorization!,
            "Content-Type": "application/json",
          },
          body: dispatch.body,
          signal: AbortSignal.timeout(60_000),
        });
        return {
          httpStatus: response.status,
          body: new Uint8Array(await response.arrayBuffer()),
        };
      },
    },
  );
  const receipt = answer.receipt;
  if (receipt.status === "uncertain")
    throw new ProviderRequestUncertainError(answer.operationId, receipt.reason);
  if (receipt.status !== "succeeded")
    throw new DataForSeoError(
      `${receipt.reason}. Response/cost evidence is stored under operationId ${answer.operationId}; do not automatically retry.`,
      receipt.taskStatus ??
        receipt.envelopeStatus ??
        receipt.httpStatus ??
        undefined,
      answer.operationId,
    );
  const envelope = answer.envelope as { tasks: Array<{ result: T }> };
  return {
    result: envelope.tasks[0]!.result,
    cost: Number(receipt.costUsdExact),
    costUsdExact: receipt.costUsdExact!,
    operationId: answer.operationId,
    replayed: answer.replayed,
    providerTaskId: receipt.providerTaskId,
  };
}
/** Explicit gap: historical counters cannot be blended with new receipts without cutover evidence. */
export async function accountBalance(): Promise<{
  balance: number;
  spentToday: number;
  spentTotal: number;
}> {
  throw new DataForSeoError(
    "Fresh account balance/blended spend is not enabled until the central usage cutover contract is configured. No provider request or legacy database query was made.",
  );
}
