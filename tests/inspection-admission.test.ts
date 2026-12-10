import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {mkdtempSync, readFileSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const mocks = vi.hoisted(() => ({inspect: vi.fn(), client: vi.fn(), bing: vi.fn()}));
vi.mock('../src/google/client.js', () => ({getSearchConsoleClient: mocks.client}));
vi.mock('../src/bing/tools/inspection.js', () => ({getUrlInfo: mocks.bing}));
// Poison every retired/SQL boundary: this journey must use ONLY the native API.
vi.mock('pg', () => ({default: {Pool: class {constructor() {throw new Error('POISONED SQL POOL');}}}}));
vi.mock('../src/store/db.js', () => {throw new Error('POISONED LEGACY DB');});
import {inspectUrl, inspectBatch} from '../src/google/tools/inspection.js';
import {inspectionInspectHandler} from '../src/tools/fluent/inspection.js';
import {inspectionBatchAdmissions, InspectionEvidenceError} from '../src/google/tools/inspection-native.js';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const property = 'sc-domain:example.test';
const url = 'https://example.test/A?x=%2f';
const context = {kind: 'global-research', purpose: 'synthetic inspection', nested: {a: 1}};
const admission = () => ({requestId: id, context: structuredClone(context)});
const raw = {inspectionResult: {indexStatusResult: {verdict: 'PASS'}}};
let events: string[];
let bodies: any[];
let reason: string;
let reserveFailure: boolean;
let finishFailure: boolean;
let commit: string | null;
function response(body: unknown, status = 200) {return new Response(JSON.stringify(body), {status, headers: commit ? {'Preference-Applied': commit} : {}});}
beforeEach(() => {
  vi.stubEnv('SEO_INSPECTION_RECOVERY_DIR', mkdtempSync(join(tmpdir(), 'seo-inspection-recovery-test-')));
  vi.stubEnv('TTS_DATA_API_URL', 'http://native.synthetic/seo');
  vi.stubEnv('TTS_DATA_API_TOKEN', 'synthetic-only');
  vi.stubEnv('SEO_DATABASE_URL', 'postgres://poison:poison@127.0.0.1:1/never');
  vi.stubEnv('DATABASE_URL', 'postgres://poison:poison@127.0.0.1:1/never');
  events = []; bodies = []; reason = 'admitted'; reserveFailure = false; finishFailure = false; commit = 'tx=commit';
  mocks.inspect.mockReset().mockImplementation(async () => {events.push('google'); return {data: structuredClone(raw)};});
  mocks.client.mockReset().mockImplementation(async () => {events.push('client'); return {urlInspection: {index: {inspect: mocks.inspect}}};});
  mocks.bing.mockReset().mockResolvedValue({});
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    expect(input).toMatch(/^http:\/\/native.synthetic\/seo\/rpc\/(reserve|finish)_url_inspection$/);
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({'Content-Profile': 'seo', 'Accept-Profile': 'seo', Prefer: 'tx=commit', Authorization: 'Bearer synthetic-only'});
    const body = JSON.parse(init.body as string); bodies.push(body);
    if (input.includes('/reserve_')) {
      events.push('reserve-committed');
      if (reserveFailure) throw new Error('unknown reserve network outcome');
      return response({admitted: reason === 'admitted', reason, request_id: body.p_request_id, attempted_at: '2026-12-10T00:00:00Z'});
    }
    events.push('finish');
    if (finishFailure) throw new Error('finish offline');
    return response({finished: true, reason: 'finished', request_id: body.p_request_id, outcome: body.p_outcome, finished_at: '2026-12-10T00:00:01Z'});
  }));
});
afterEach(() => {vi.unstubAllEnvs(); vi.unstubAllGlobals();});
describe('shared Google native admission boundary', () => {
  it('commits reserve before resolving client and dispatch; finishes private raw before returning exact identity', async () => {
    expect(await inspectUrl(property, url, 'en-US', undefined, admission())).toEqual(raw);
    expect(events).toEqual(['reserve-committed', 'client', 'google', 'finish']);
    expect(bodies[0]).toEqual({p_request_id: id, p_property: property, p_url: url, p_context: context, p_site_id: null});
    expect(mocks.inspect).toHaveBeenCalledWith({requestBody: {siteUrl: property, inspectionUrl: url, languageCode: 'en-US'}}, {retry: false});
    expect(bodies[1]).toEqual({p_request_id: id, p_outcome: 'success', p_response: raw, p_error: null});
    expect(readdirSync(process.env.SEO_INSPECTION_RECOVERY_DIR!)).toEqual([]);
  });
  it.each(['missing_policy', 'cutover_wait', 'rolling_24h_limit', 'per_minute_limit', 'replay'])('never dispatches %s', async denied => {
    reason = denied;
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toThrow(denied);
    expect(events).toEqual(['reserve-committed']); expect(mocks.client).not.toHaveBeenCalled();
  });
  it('fails missing API even with poisoned legacy DSNs; does not auth or inspect', async () => {
    vi.stubEnv('TTS_DATA_API_URL', '');
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toThrow('TTS_DATA_API_URL');
    expect(events).toEqual([]);
  });
  it('fails legacy single/batch without caller identity before any transport', async () => {
    await expect(inspectUrl(property, url)).rejects.toThrow('requestId');
    await expect(inspectBatch(property, [url])).rejects.toThrow('operationId');
    expect(events).toEqual([]);
  });
  it.each([null, 'tx=rollback'])('requires confirmed reserve commit (%s)', async value => {
    commit = value;
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toThrow('Reservation not confirmed');
    expect(mocks.inspect).not.toHaveBeenCalled();
  });
  it('does not retry an unknown reserve failure', async () => {
    reserveFailure = true;
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toMatchObject({requestId: id, retryable: false});
    expect(events).toEqual(['reserve-committed']);
  });
  it('records unknown Google transport failure as uncertain, never retries even if finish fails', async () => {
    mocks.inspect.mockRejectedValue(new Error('socket lost')); finishFailure = true;
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toMatchObject({requestId: id, retryable: false});
    expect(bodies[1]).toEqual({p_request_id: id, p_outcome: 'uncertain', p_response: null, p_error: 'socket lost'});
    expect(mocks.inspect).toHaveBeenCalledTimes(1); expect(events).toEqual(['reserve-committed', 'client', 'finish']);
  });
  it('retains Google HTTP error raw in uncertain finish and recovery spool if persistence fails', async () => {
    const response = {error: {code: 503, message: 'synthetic provider failure'}};
    mocks.inspect.mockRejectedValue(Object.assign(new Error('HTTP failure'), {response: {data: response}}));
    finishFailure = true;
    let caught: InspectionEvidenceError | undefined;
    try {await inspectUrl(property, url, 'en-US', undefined, admission());} catch (error) {caught = error as InspectionEvidenceError;}
    expect(caught?.rawResponse).toEqual(response);
    expect(bodies[1]).toMatchObject({p_outcome: 'uncertain', p_response: response});
    expect(JSON.parse(readFileSync(caught!.recoveryPath!, 'utf8')).response).toEqual(response);
  });
  it('retains successful raw response on persistence failure without second dispatch or finish', async () => {
    finishFailure = true;
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toMatchObject({name: 'InspectionEvidenceError', requestId: id, rawResponse: raw});
    const files = readdirSync(process.env.SEO_INSPECTION_RECOVERY_DIR!);
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(process.env.SEO_INSPECTION_RECOVERY_DIR!, files[0]), 'utf8'))).toEqual({version: 1, request_id: id, property, url, context, site_id: null, outcome: 'success', error: null, response: raw});
    expect(events).toEqual(['reserve-committed', 'client', 'google', 'finish']);
  });
  it('rejects malformed/mismatched reservation responses and HTTP failures', async () => {
    for (const result of [{admitted: true, reason: 'admitted', request_id: 'wrong'}, {admitted: true, reason: 'admitted', request_id: id, attempted_at: 'bad'}]) {
      vi.mocked(fetch).mockResolvedValueOnce(response(result));
      await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toThrow('Reservation not confirmed');
    }
    vi.mocked(fetch).mockResolvedValueOnce(response({}, 403));
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toThrow('Reservation not confirmed');
    expect(mocks.inspect).not.toHaveBeenCalled();
  });
  it('rejects URL normalization/fallback, invalid context and missing identity before transport', async () => {
    for (const bad of ['example.test/path', 'sc-domain:example.test/path', ' '+url]) await expect(inspectUrl(property, bad, 'en-US', undefined, admission())).rejects.toThrow();
    await expect(inspectUrl(property, url, 'en-US', undefined, {...admission(), context: {bad: undefined}})).rejects.toThrow('JSON');
    await expect(inspectUrl(property, url, 'en-US', undefined, {...admission(), requestId: ''})).rejects.toThrow('UUID');
    expect(events).toEqual([]);
  });
  it('detaches caller context before awaiting reserve', async () => {
    const options = admission(); const pending = inspectUrl(property, url, 'en-US', undefined, options);
    options.context.nested.a = 99;
    await pending; expect(bodies[0].p_context).toEqual(context);
  });
  it('honors supplied existing client only after admission', async () => {
    reason = 'replay';
    await expect(inspectUrl(property, url, 'en-US', {urlInspection: {index: {inspect: mocks.inspect}}} as any, admission())).rejects.toThrow('replay');
    expect(mocks.inspect).not.toHaveBeenCalled();
  });
});
describe('actual fluent and batch handlers', () => {
  it('derives stable perURL IDs for reordered/subset retry; distinct URLs never share one', () => {
    const a = inspectionBatchAdmissions(property, [url, url+'/b'], {operationId: id, context});
    const b = inspectionBatchAdmissions(property, [url+'/b', url], {operationId: id, context});
    expect(a[0].requestId).toBe(b[1].requestId); expect(a[1].requestId).toBe(b[0].requestId);
    expect(a[0].requestId).not.toBe(a[1].requestId);
    expect(inspectionBatchAdmissions(property, [url], {operationId: id, context})[0].requestId).toBe(a[0].requestId);
  });
  it('rejects invalid batch in full before any dispatch', async () => {
    await expect(inspectBatch(property, [url, 'bad'], 'en-US', {operationId: id, context})).rejects.toThrow();
    await expect(inspectBatch(property, [url, url], 'en-US', {requestIds: [id, id], context})).rejects.toThrow('distinct');
    expect(events).toEqual([]);
  });
  it('uses explicit perURL IDs, exposes identity and raw on batch persistence failures', async () => {
    finishFailure = true;
    const result = await inspectBatch(property, [url], 'en-US', {requestIds: [id], context});
    expect(result[0]).toMatchObject({url, requestId: id, rawResponse: raw}); expect(result[0].error).toContain('persistence unavailable');
  });
  it('runs actual fluent single handler and saves raw before successful response', async () => {
    const result = await inspectionInspectHandler({siteUrl: property, urls: [url], engine: 'google', requestId: id, context});
    expect(JSON.parse(result.content[0].text).google).toBeDefined(); expect(events).toEqual(['reserve-committed', 'client', 'google', 'finish']);
  });
  it('fluent error preserves raw and durable recovery location, not only error text', async () => {
    finishFailure = true;
    const result = await inspectionInspectHandler({siteUrl: property, urls: [url], engine: 'google', requestId: id, context});
    const error = JSON.parse(result.content[0].text).google;
    expect(error.rawResponse).toEqual(raw); expect(error.requestId).toBe(id);
    expect(JSON.parse(readFileSync(error.recoveryPath, 'utf8')).response).toEqual(raw);
  });
  it('reports recovery filesystem failure without losing in-memory raw or retrying', async () => {
    finishFailure = true; vi.stubEnv('SEO_INSPECTION_RECOVERY_DIR', 'not-absolute');
    await expect(inspectUrl(property, url, 'en-US', undefined, admission())).rejects.toMatchObject({rawResponse: raw, recoveryError: expect.stringContaining('absolute'), retryable: false});
    expect(mocks.inspect).toHaveBeenCalledOnce();
  });
  it('runs actual fluent batch and prevents replay dispatch', async () => {
    reason = 'replay';
    const result = await inspectionInspectHandler({siteUrl: property, urls: [url, url+'/b'], engine: 'google', operationId: id, context});
    expect(result.content[0].text).toContain('replay'); expect(mocks.inspect).not.toHaveBeenCalled(); expect(bodies).toHaveLength(2);
  });
  it('Google/all missing identity fail before Bing or Google; Bing-only stays unchanged', async () => {
    await expect(inspectionInspectHandler({siteUrl: property, urls: [url]})).rejects.toThrow('operationId');
    expect(mocks.bing).not.toHaveBeenCalled();
    await inspectionInspectHandler({siteUrl: property, urls: [url], engine: 'bing'});
    expect(mocks.bing).toHaveBeenCalledOnce(); expect(events).toEqual([]);
  });
});
