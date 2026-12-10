import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export type InspectionContext = Record<string, unknown>;
export type InspectionAdmission = { requestId: string; context: InspectionContext; siteId?: string | null };
export type InspectionBatchAdmission = {
  operationId?: string;
  requestIds?: string[];
  context: InspectionContext;
  siteId?: string | null;
};
export type InspectionRequest = InspectionAdmission & { property: string; url: string };
export type InspectionNativeConfig = { apiUrl: string; apiToken: string; fetchImpl?: typeof fetch };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function requireUuid(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error(`Caller-supplied stable UUID ${name} required; never retry with a new identity`);
}
function jsonObject(value: unknown): asserts value is InspectionContext {
  const visit = (v: unknown): void => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
    if (typeof v === 'number' && Number.isFinite(v)) return;
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) { Object.values(v).forEach(visit); return; }
    throw new Error('Inspection context/response must contain only JSON values');
  };
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Explicit inspection JSON object context/response required');
  visit(value);
}
export function validateInspectionRequest(request: InspectionRequest): InspectionRequest {
  requireUuid(request?.requestId, 'requestId');
  for (const value of [request.property, request.url]) {
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.includes('\0')) throw new Error('Exact nonblank property and absolute URL required; no normalization');
  }
  const url = new URL(request.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Absolute HTTP(S) inspection URL required');
  if (!request.property.startsWith('sc-domain:')) {
    const property = new URL(request.property);
    if (!['http:', 'https:'].includes(property.protocol) || property.username || property.password) throw new Error('Exact GSC property required');
  } else if (!request.property.slice(10) || /[\s/]/.test(request.property.slice(10))) throw new Error('Exact GSC domain property required');
  if (request.siteId != null) requireUuid(request.siteId, 'siteId');
  jsonObject(request.context);
  // Freeze a detached identity before any asynchronous reserve/dispatch boundary.
  return JSON.parse(JSON.stringify(request)) as InspectionRequest;
}
export function inspectionBatchAdmissions(property: string, urls: string[], admission?: InspectionBatchAdmission): InspectionRequest[] {
  if (!admission) throw new Error('Explicit batch operationId or perURL requestIds and context required');
  if (!urls.length) throw new Error('At least one inspection URL required');
  if (admission.requestIds && admission.operationId) throw new Error('Supply operationId OR requestIds, not both');
  if (admission.requestIds) {
    if (admission.requestIds.length !== urls.length || new Set(admission.requestIds.map(id => id.toLowerCase())).size !== urls.length) throw new Error('One distinct requestId per URL required');
  } else requireUuid(admission.operationId, 'operationId');
  return urls.map((url, index) => {
    // URL rather than position: reordered/subset retries retain the same identity.
    const hex = createHash('sha256').update(JSON.stringify(['url-inspection-v1', admission.operationId?.toLowerCase(), property, url])).digest('hex');
    const requestId = admission.requestIds?.[index] ?? `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
    return validateInspectionRequest({requestId, property, url, context: admission.context, siteId: admission.siteId ?? null});
  });
}
export class InspectionAdmissionError extends Error {
  readonly retryable = false;
  constructor(readonly requestId: string, readonly reason: string) {
    super(`URL Inspection not dispatched: ${reason}. Keep requestId ${requestId}; do not retry with a new identity.`);
    this.name = 'InspectionAdmissionError';
  }
}
export class InspectionEvidenceError extends Error {
  readonly retryable = false;
  recoveryPath?: string;
  recoveryError?: string;
  constructor(readonly requestId: string, message: string, readonly rawResponse: unknown = null, options?: ErrorOptions) {
    super(`${message}. Admission remains spent; keep requestId ${requestId}; do not retry with a new identity.`, options);
    this.name = 'InspectionEvidenceError';
  }
}
/** Failure-only, append-only durable recovery. Never redispatches or invents identity. */
export function retainInspectionRecovery(request: InspectionRequest, response: unknown, outcome: 'success' | 'uncertain' = 'success', error: string | null = null): string {
  const dir = process.env.SEO_INSPECTION_RECOVERY_DIR ?? (process.env.PI_CODING_AGENT_DIR
    ? join(process.env.PI_CODING_AGENT_DIR, 'runtime', 'inspection-recovery')
    : join(homedir(), '.search-console-mcp', 'runtime', 'inspection-recovery'));
  if (!isAbsolute(dir)) throw new Error('SEO_INSPECTION_RECOVERY_DIR must be absolute');
  const body = JSON.stringify({version: 1, request_id: request.requestId, property: request.property, url: request.url,
    context: request.context, site_id: request.siteId ?? null, outcome, error, response});
  const hash = createHash('sha256').update(body).digest('hex');
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const path = join(dir, `${request.requestId.toLowerCase()}-${hash}.json`);
  let fd: number;
  let created = true;
  try { fd = openSync(path, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(path, 'utf8') !== body) throw error;
    fd = openSync(path, 'r+');
    created = false;
  }
  try {if (created) writeFileSync(fd, body, 'utf8'); fsyncSync(fd);} finally {closeSync(fd);}
  // POSIX also needs the directory entry flushed. Windows Node cannot open a
  // directory fd: file fsync guarantees process-exit recovery, not power-loss survival.
  if (process.platform !== 'win32') {
    const directory = openSync(dir, 'r');
    try {fsyncSync(directory);} finally {closeSync(directory);}
  }
  return path;
}
export function inspectionNativeConfig(env: NodeJS.ProcessEnv = process.env): InspectionNativeConfig {
  const apiUrl = env.TTS_DATA_API_URL, apiToken = env.TTS_DATA_API_TOKEN;
  if (!apiUrl || !apiToken) throw new Error('TTS_DATA_API_URL and TTS_DATA_API_TOKEN required for native inspection admission; no database fallback');
  return {apiUrl, apiToken};
}
/** Narrow native API surface; never imports a database/pool or runs DDL. */
export class InspectionNativeClient {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly config: InspectionNativeConfig) {
    const url = new URL(config.apiUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !config.apiToken) throw new Error('Dedicated native API URL/token required');
    this.base = config.apiUrl.replace(/\/$/, '');
    this.fetchImpl = config.fetchImpl ?? fetch;
  }
  private async rpc(name: 'reserve_url_inspection' | 'finish_url_inspection', body: unknown): Promise<any> {
    const response = await this.fetchImpl(`${this.base}/rpc/${name}`, {
      method: 'POST', redirect: 'error',
      headers: {Authorization: `Bearer ${this.config.apiToken}`, 'Content-Type': 'application/json', 'Content-Profile': 'seo', 'Accept-Profile': 'seo', Prefer: 'tx=commit'},
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Native inspection ${name} failed (${response.status})`);
    // Require explicit server confirmation, not a deployment-default assumption.
    // PostgREST must allow the tx=commit override (db-tx-end=commit-allow-override).
    if (!response.headers.get('preference-applied')?.split(',').some(value => value.trim() === 'tx=commit')) throw new Error('Native inspection transaction commit was not confirmed');
    return response.json();
  }
  async reserve(request: InspectionRequest): Promise<void> {
    const result = await this.rpc('reserve_url_inspection', {p_request_id: request.requestId, p_property: request.property, p_url: request.url, p_context: request.context, p_site_id: request.siteId ?? null});
    if (result?.request_id?.toLowerCase() !== request.requestId.toLowerCase() || typeof result.attempted_at !== 'string' || !Number.isFinite(Date.parse(result.attempted_at))) throw new Error('Invalid native inspection reservation receipt');
    if (result.admitted !== true || result.reason !== 'admitted') throw new InspectionAdmissionError(request.requestId, String(result.reason ?? 'invalid reservation'));
  }
  async finish(requestId: string, outcome: 'success' | 'error' | 'uncertain', response: unknown, error: string | null): Promise<void> {
    const result = await this.rpc('finish_url_inspection', {p_request_id: requestId, p_outcome: outcome, p_response: response, p_error: error});
    if (result?.request_id?.toLowerCase() !== requestId.toLowerCase() || result.outcome !== outcome || !((result.finished === true && result.reason === 'finished') || (result.finished === false && result.reason === 'replay')) || !Number.isFinite(Date.parse(result.finished_at))) throw new Error('Invalid native inspection finish receipt');
  }
}
export async function admittedInspection<T extends object>(input: InspectionRequest, dispatch: (request: InspectionRequest) => Promise<T>, native = new InspectionNativeClient(inspectionNativeConfig())): Promise<T> {
  const request = validateInspectionRequest(input);
  try { await native.reserve(request); }
  catch (error) {
    if (error instanceof InspectionAdmissionError) throw error;
    throw new InspectionEvidenceError(request.requestId, 'Reservation not confirmed; no Google request dispatched', null, {cause: error});
  }
  let response: T;
  try { response = await dispatch(request); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let rawError: InspectionContext | null = null;
    const candidate = (error as {response?: {data?: unknown}} | null)?.response?.data;
    try { if (candidate != null) {jsonObject(candidate); rawError = candidate;} } catch { /* Not a JSON object response. */ }
    const failure = new InspectionEvidenceError(request.requestId, `Google outcome uncertain: ${message}`, rawError, {cause: error});
    // Transport/auth/client failures cannot prove Google did not receive a request.
    try { await native.finish(request.requestId, 'uncertain', rawError, message); }
    catch {
      if (rawError !== null) {
        try {failure.recoveryPath = retainInspectionRecovery(request, rawError, 'uncertain', message);}
        catch (recoveryError) {failure.recoveryError = `Durable recovery failed: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`;}
      }
    }
    throw failure;
  }
  try { jsonObject(response); await native.finish(request.requestId, 'success', response, null); }
  catch (error) {
    const failure = new InspectionEvidenceError(request.requestId, 'Google response received but raw persistence unavailable', response, {cause: error});
    try { failure.recoveryPath = retainInspectionRecovery(request, response); }
    catch (recoveryError) { failure.recoveryError = `Durable recovery failed: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`; }
    throw failure;
  }
  return response;
}
