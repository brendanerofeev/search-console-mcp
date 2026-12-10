import type pg from "pg";
import { centralWrite } from "../store/central-writer.js";
import {
  assertJson,
  fingerprint,
  bodyFingerprint,
  parseReceipt,
  type Json,
  type Receipt,
} from "./receipt-format.js";

export type ProviderContext =
  | {
      kind: "global-research";
      purpose: string;
      manifest?: Record<string, Json>;
    }
  | {
      kind: "site";
      siteId: string;
      siteUrl: string;
      domainId: number;
      organisationId: number;
      market?: Record<string, Json>;
      keywordIds?: Record<string, string>;
      manifest?: Record<string, Json>;
    };
export type ProviderRequest = {
  operationId: string;
  endpoint: string;
  task: Record<string, unknown>;
  context: ProviderContext;
};
export type StoredProviderRequest = Omit<ProviderRequest, "task"> & { task: Record<string, unknown> | null };
export type ProviderTransport = (request: {
  operationId: string;
  endpoint: string;
  body: string;
}) => Promise<{ httpStatus: number; body: Uint8Array }>;
export type ProviderWrite = <T>(
  work: (client: pg.PoolClient) => Promise<T>,
) => Promise<T>;
export type ProviderResult = {
  operationId: string;
  replayed: boolean;
  receipt: Receipt;
  responseBody: Uint8Array | null;
  envelope: unknown | null;
};
export class ProviderRequestUncertainError extends Error {
  readonly retryable = false;
  constructor(
    readonly operationId: string,
    message: string,
  ) {
    super(
      `${message} Keep operationId ${operationId}; do not retry with a new id.`,
    );
    this.name = "ProviderRequestUncertainError";
  }
}
export class ProviderOperationBindingError extends Error {
  constructor(readonly operationId: string) {
    super(
      `Operation ${operationId} is already bound to different endpoint/task/context. No provider request was sent.`,
    );
    this.name = "ProviderOperationBindingError";
  }
}
const allowed = new Set([
  "/keywords_data/google_ads/search_volume/live",
  "/backlinks/summary/live",
  "/backlinks/domain_intersection/live",
  "/backlinks/referring_domains/live",
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function required(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.includes("\u0000"))
    throw new Error(`Explicit ${name} is required`);
}
function validate(input: ProviderRequest) {
  if (!uuid.test(input.operationId))
    throw new Error(
      "Caller-supplied stable UUID operationId is required before paid dispatch",
    );
  if (!allowed.has(input.endpoint))
    throw new Error("Unsupported canonical DataForSEO endpoint");
  assertJson(input.task);
  assertJson(input.context);
  if (
    !input.task ||
    Array.isArray(input.task) ||
    typeof input.task !== "object"
  )
    throw new Error("Expected one provider task object");
  const c = input.context;
  if (c.kind === "global-research") {
    if (
      Object.keys(c).some((k) => !["kind", "purpose", "manifest"].includes(k))
    )
      throw new Error("Unknown global research context field");
    required(c.purpose, "research purpose");
  } else if (c.kind === "site") {
    if (
      Object.keys(c).some(
        (k) =>
          ![
            "kind",
            "siteId",
            "siteUrl",
            "domainId",
            "organisationId",
            "market",
            "keywordIds",
            "manifest",
          ].includes(k),
      )
    )
      throw new Error("Unknown site context field");
    if (
      !uuid.test(c.siteId) ||
      !Number.isSafeInteger(c.domainId) ||
      c.domainId < 1 ||
      !Number.isSafeInteger(c.organisationId) ||
      c.organisationId < 1
    )
      throw new Error("Explicit canonical site/core identity is required");
    required(c.siteUrl, "site property");
    if (c.keywordIds)
      for (const [query, id] of Object.entries(c.keywordIds)) {
        required(query, "keyword");
        if (!uuid.test(id)) throw new Error("Invalid existing keyword mapping");
      }
  } else
    throw new Error(
      "Explicit global-research or mapped-site context is required",
    );
  if (
    c.manifest &&
    (Array.isArray(c.manifest) || typeof c.manifest !== "object")
  )
    throw new Error(
      "High-level operation manifest must be an explicit JSON object",
    );
  if (input.endpoint.startsWith("/backlinks/")) {
    const domain = (value: unknown) =>
      typeof value === "string" && !value.startsWith("www.") &&
      /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(value);
    if (input.endpoint.includes("/domain_intersection/")) {
      const targets = input.task.targets;
      if (
        !targets ||
        typeof targets !== "object" ||
        Array.isArray(targets) ||
        !Object.keys(targets).length ||
        Object.keys(targets).length > 20 ||
        Object.keys(targets).some(k => !/^[1-9][0-9]*$/.test(k) || Number(k)>20) ||
        new Set(Object.values(targets)).size !== Object.keys(targets).length ||
        Object.values(targets).some((v) => !domain(v))
      )
        throw new Error("Explicit canonical target domains are required");
      if (
        !Array.isArray(input.task.exclude_targets) ||
        !input.task.exclude_targets.length ||
        new Set(input.task.exclude_targets).size !== input.task.exclude_targets.length ||
        input.task.exclude_targets.some((v) => !domain(v))
      )
        throw new Error("Explicit canonical excluded domains are required");
    } else if (!domain(input.task.target))
      throw new Error("Explicit canonical target domain is required");
    if (
      !input.endpoint.includes("/summary/") &&
      (!Number.isSafeInteger(input.task.limit) ||
        Number(input.task.limit) < 1 ||
        Number(input.task.limit) > 1000)
    )
      throw new Error("Explicit bounded backlink limit is required");
    if (
      input.endpoint.includes("/summary/") &&
      input.task.internal_list_limit !== 1
    )
      throw new Error(
        "Summary requests require explicit internal_list_limit=1",
      );
  }
  if (input.endpoint.includes("/search_volume/")) {
    const t = input.task;
    if (
      !Array.isArray(t.keywords) ||
      !t.keywords.length ||
      t.keywords.length > 1000 ||
      t.keywords.some((k) => typeof k !== "string" || !k.trim())
    )
      throw new Error("Expected 1..1000 explicit keywords");
    if (
      (t.location_name == null) === (t.location_code == null) ||
      (t.language_name == null) === (t.language_code == null)
    )
      throw new Error(
        "Exactly one explicit provider location and language is required; no market defaults",
      );
    if (t.location_name != null) required(t.location_name, "provider location");
    if (t.language_name != null) required(t.language_name, "provider language");
    if (t.language_code != null)
      required(t.language_code, "provider language code");
    if (
      t.location_code != null &&
      (!Number.isSafeInteger(t.location_code) || Number(t.location_code) < 1)
    )
      throw new Error("Invalid explicit location code");
    if (c.kind === "site") {
      if (
        !c.market ||
        fingerprint(c.market) !==
          fingerprint(
            Object.fromEntries(
              Object.entries(t).filter(([k]) =>
                [
                  "location_name",
                  "location_code",
                  "language_name",
                  "language_code",
                ].includes(k),
              ),
            ) as Json,
          )
      )
        throw new Error(
          "Mapped-site market must exactly declare the requested provider location/language",
        );
    }
  }
  const task = JSON.parse(JSON.stringify(input.task)) as Record<string, Json>;
  const context = JSON.parse(JSON.stringify(c)) as ProviderContext;
  const body = JSON.stringify([task]);
  if (Buffer.byteLength(body) > 1024 * 1024)
    throw new Error("Provider task exceeds 1 MiB limit");
  return {
    operationId: input.operationId.toLowerCase(),
    endpoint: input.endpoint,
    task,
    context,
    body,
    binding: fingerprint({ endpoint: input.endpoint, task, context } as Json),
    dispatch: fingerprint({ endpoint: input.endpoint, task } as Json),
  };
}
function uncertain(operationId: string, reason: string): Receipt {
  return {
    version: 1,
    status: "uncertain",
    reason,
    operationId,
    httpStatus: null,
    envelopeStatus: null,
    taskStatus: null,
    providerTaskId: null,
    costUsdExact: null,
    chargeState: "unknown",
    costEvidence: null,
  };
}
function result(
  operationId: string,
  replayed: boolean,
  receipt: Receipt,
  body: Uint8Array | null,
): ProviderResult {
  let envelope: unknown | null = null;
  if (body)
    try {
      envelope = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(body),
      );
    } catch {
      /* Raw bytes, not invented facts, are the evidence. */
    }
  return { operationId, replayed, receipt, responseBody: body, envelope };
}
async function stored(client: pg.PoolClient, id: string) {
  const rows = await client.query(
    `SELECT phase,receipt,response_body FROM seo_private.provider_request_event
        WHERE operation_id=$1 ORDER BY CASE phase WHEN 'response' THEN 0 WHEN 'uncertain' THEN 1 ELSE 2 END`,
    [id],
  );
  return rows.rows[0] as
    | { phase: string; receipt: Receipt; response_body: Buffer | null }
    | undefined;
}
async function verifyContext(client: pg.PoolClient, context: ProviderContext) {
  if (context.kind !== "site") return;
  const rows = await client.query(
    `SELECT s.id FROM seo.site s JOIN core.domains d ON d.id=s.domain_id
        WHERE s.id=$1 AND s.gsc_property=$2 AND d.id=$3 AND d.organisation_id=$4
        AND (SELECT count(*) FROM seo.site WHERE gsc_property=$2)=1 FOR SHARE OF s`,
    [context.siteId, context.siteUrl, context.domainId, context.organisationId],
  );
  if (rows.rowCount !== 1)
    throw new Error(
      "Exact canonical site/property/core mapping is required before provider dispatch",
    );
  for (const [query, id] of Object.entries(context.keywordIds ?? {})) {
    const found = await client.query(
      "SELECT id FROM seo.keyword WHERE id=$1 AND site_id=$2 AND query=$3 FOR SHARE",
      [id, context.siteId, query],
    );
    if (found.rowCount !== 1)
      throw new Error(
        "Existing keyword/site mapping mismatch; no provider request sent",
      );
  }
}
/** Recover the exact original task/context before recomputing mutable candidate sets. */
export async function getDataForSeoRequest(
  operationId: string,
): Promise<StoredProviderRequest | null> {
  if (!uuid.test(operationId))
    throw new Error("A known UUID operationId is required");
  return centralWrite(async (client) => {
    const row = (
      await client.query(
        "SELECT endpoint,request_body,request_context FROM seo_private.provider_request WHERE operation_id=$1",
        [operationId],
      )
    ).rows[0];
    if (!row) return null;
    const tasks = row.request_body === null ? null : JSON.parse(row.request_body);
    if (tasks !== null && (!Array.isArray(tasks) || tasks.length !== 1))
      throw new ProviderRequestUncertainError(
        operationId,
        "Stored original provider task is invalid",
      );
    return {
      operationId: operationId.toLowerCase(),
      endpoint: row.endpoint,
      task: tasks === null ? null : tasks[0],
      context: row.request_context,
    };
  });
}
/** Consume a no-work tool intent without inventing a provider task/response/charge. */
export async function recordNoWorkOperation(input: Omit<ProviderRequest,"task">): Promise<ProviderResult> {
  if(!uuid.test(input.operationId)||!allowed.has(input.endpoint))throw new Error("A stable operation id and known endpoint are required");
  assertJson(input.context);
  const context=input.context;
  if(context.kind!=="site"&&context.kind!=="global-research")throw new Error("Explicit no-work owner context is required");
  if(!context.manifest||Array.isArray(context.manifest)||typeof context.manifest!=="object"||!Object.hasOwn(context.manifest,"eligibility"))throw new Error("No-work intent requires the original eligibility/options manifest");
  if(context.kind==='global-research')required(context.purpose,'research purpose');
  else if(!uuid.test(context.siteId)||!Number.isSafeInteger(context.domainId)||!Number.isSafeInteger(context.organisationId))throw new Error('Explicit no-work site/core mapping required');
  const id=input.operationId.toLowerCase();
  const binding=fingerprint({endpoint:input.endpoint,task:null,context} as Json);
  return centralWrite(async client=>{
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`provider-operation:${id}`]);
    const existing=(await client.query('SELECT binding_fingerprint FROM seo_private.provider_request WHERE operation_id=$1',[id])).rows[0];
    if(existing){
      if(existing.binding_fingerprint!==binding)throw new ProviderOperationBindingError(id);
      const event=await stored(client,id);
      if(!event||event.phase!=='not-dispatched')throw new ProviderRequestUncertainError(id,'Original operation is not a local no-work intent');
      return result(id,true,event.receipt,null);
    }
    await verifyContext(client,context);
    const receipt:Receipt={...uncertain(id,'no-eligible-mapped-terms'),status:'not-dispatched',chargeState:'not-dispatched'};
    await client.query(`INSERT INTO seo_private.provider_request(operation_id,provider,endpoint,binding_fingerprint,dispatch_fingerprint,request_body,request_context,site_id)
      VALUES($1,'dataforseo',$2,$3,$4,NULL,$5,$6)`,[id,input.endpoint,binding,fingerprint({localNoWork:true,endpoint:input.endpoint,context} as Json),context,context.kind==='site'?context.siteId:null]);
    await client.query("INSERT INTO seo_private.provider_request_event(operation_id,phase,receipt) VALUES($1,'not-dispatched',$2)",[id,receipt]);
    return result(id,false,receipt,null);
  });
}
/** Read a known operation without provider credentials, dispatch or identity invention. */
export async function getDataForSeoReceipt(
  operationId: string,
): Promise<ProviderResult | null> {
  if (!uuid.test(operationId))
    throw new Error("A known UUID operationId is required");
  return centralWrite(async (client) => {
    const e = await stored(client, operationId);
    if (!e) return null;
    return result(
      operationId.toLowerCase(),
      true,
      e.phase === "dispatch-intent"
        ? uncertain(
            operationId.toLowerCase(),
            "Request already dispatched or still in flight; no new request sent",
          )
        : e.receipt,
      e.response_body,
    );
  });
}
/** Transport is injected; this module never finds credentials or calls a provider itself. */
export async function executeDataForSeoRequest(
  input: ProviderRequest,
  deps: {
    transport: ProviderTransport;
    write?: ProviderWrite;
    beforeIntent?: () => void;
  },
): Promise<ProviderResult> {
  const request = validate(input),
    write = deps.write ?? centralWrite;
  const preflight = await write(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `provider-operation:${request.operationId}`,
    ]);
    const existing = (
      await client.query(
        "SELECT binding_fingerprint FROM seo_private.provider_request WHERE operation_id=$1",
        [request.operationId],
      )
    ).rows[0];
    if (existing && existing.binding_fingerprint !== request.binding)
      throw new ProviderOperationBindingError(request.operationId);
    if (existing) {
      const event = await stored(client, request.operationId);
      if (!event)
        throw new ProviderRequestUncertainError(
          request.operationId,
          "Stored operation has no dispatch evidence. Manual recovery is required.",
        );
      return { dispatch: false, event };
    }
    await verifyContext(client, request.context);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `provider-payload:${request.dispatch}`,
    ]);
    const unresolved = (
      await client.query(
        `SELECT r.operation_id FROM seo_private.provider_request r
            LEFT JOIN seo_private.provider_request_event e ON e.operation_id=r.operation_id AND e.phase='response'
            WHERE r.dispatch_fingerprint=$1 AND (e.id IS NULL OR e.receipt->>'status'='uncertain' OR e.receipt->>'chargeState'='unknown') LIMIT 1`,
        [request.dispatch],
      )
    ).rows[0];
    if (unresolved)
      throw new ProviderRequestUncertainError(
        unresolved.operation_id,
        "An identical paid payload already has an unresolved dispatch; a new id cannot retry it.",
      );
    // Prove the response insert/read contract before a paid transport can run.
    const grants = (
      await client.query(`SELECT has_table_privilege(current_user,'seo_private.provider_request_event','INSERT')
            AND has_table_privilege(current_user,'seo_private.provider_request_event','SELECT') AS ok`)
    ).rows[0];
    if (!grants?.ok)
      throw new Error(
        "Central provider receipt privileges are unavailable; no request sent",
      );
    await client.query(
      "SELECT response_body,response_fingerprint,cost_usd,receipt FROM seo_private.provider_request_event LIMIT 0",
    );
    deps.beforeIntent?.();
    await client.query(
      `INSERT INTO seo_private.provider_request(operation_id,provider,endpoint,binding_fingerprint,dispatch_fingerprint,request_body,request_context,site_id)
            VALUES($1,'dataforseo',$2,$3,$4,$5,$6,$7)`,
      [
        request.operationId,
        request.endpoint,
        request.binding,
        request.dispatch,
        request.body,
        request.context,
        request.context.kind === "site" ? request.context.siteId : null,
      ],
    );
    const receipt = uncertain(
      request.operationId,
      "Dispatch intent committed; provider delivery/charge is not yet confirmed",
    );
    await client.query(
      `INSERT INTO seo_private.provider_request_event(operation_id,phase,receipt) VALUES($1,'dispatch-intent',$2)`,
      [request.operationId, receipt],
    );
    return { dispatch: true, event: null };
  });
  if (!preflight.dispatch) {
    const e = preflight.event!;
    const receipt =
      e.phase === "dispatch-intent"
        ? uncertain(
            request.operationId,
            "Request already dispatched or still in flight; no new request sent",
          )
        : e.receipt;
    return result(request.operationId, true, receipt, e.response_body);
  }
  // This point is reached only after intent COMMIT. No retry loop exists.
  let response: { httpStatus: number; body: Uint8Array } | null = null;
  let receipt: Receipt;
  try {
    const received = await deps.transport({
      operationId: request.operationId,
      endpoint: request.endpoint,
      body: request.body,
    });
    if (
      !Number.isInteger(received.httpStatus) ||
      received.httpStatus < 100 ||
      received.httpStatus > 599 ||
      !(received.body instanceof Uint8Array)
    )
      throw new Error("Invalid provider transport response");
    response = received;
    receipt = parseReceipt(
      request.operationId,
      response.httpStatus,
      response.body,
    );
  } catch {
    receipt = uncertain(
      request.operationId,
      "Provider dispatch failed or timed out; charge/result is unknown",
    );
  }
  const persist = async (phase: "response" | "uncertain", value: Receipt) =>
    write(async (client) => {
      await client.query(
        `INSERT INTO seo_private.provider_request_event
            (operation_id,phase,http_status,response_body,response_fingerprint,cost_usd,receipt)
            VALUES($1,$2,$3,$4,$5,$6::numeric,$7) ON CONFLICT(operation_id,phase) DO NOTHING`,
        [
          request.operationId,
          phase,
          response?.httpStatus ?? null,
          response ? Buffer.from(response.body) : null,
          response ? bodyFingerprint(response.body) : null,
          value.costUsdExact,
          value,
        ],
      );
    });
  try {
    await persist(response ? "response" : "uncertain", receipt);
  } catch {
    // COMMIT acknowledgement might have been lost. Read back before deciding
    // that this is unresolved, but NEVER re-enter the paid transport.
    try {
      const found = await write((client) =>
        stored(client, request.operationId),
      );
      if (found && found.phase !== "dispatch-intent")
        return result(
          request.operationId,
          false,
          found.receipt,
          found.response_body,
        );
    } catch {
      /* The original operation remains durable even if the store is unavailable. */
    }
    receipt = {
      ...receipt,
      status: "uncertain",
      reason:
        "Provider may have charged; central receipt persistence failed. Recover this operation without redispatch.",
    };
    try {
      await persist("uncertain", receipt);
    } catch {
      throw new ProviderRequestUncertainError(
        request.operationId,
        receipt.reason,
      );
    }
  }
  return result(request.operationId, false, receipt, response?.body ?? null);
}
