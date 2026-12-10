import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {createHmac, randomBytes, randomUUID} from 'node:crypto';
import {copyFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
const google = vi.hoisted(() => ({inspect: vi.fn(), client: vi.fn()}));
vi.mock('../src/google/client.js', () => ({getSearchConsoleClient: google.client}));
import {inspectUrl, inspectBatch} from '../src/google/tools/inspection.js';
import {inspectionInspectHandler} from '../src/tools/fluent/inspection.js';
import {legacyFallbackMap} from '../src/legacy/fallback-router.js';
const enabled = process.env.SEO_INSPECTION_LOCAL_POSTGREST === '1';
const property = 'sc-domain:synthetic.test';
const url = 'https://synthetic.test/A?x=%2f';
const context = {kind: 'global-research', purpose: 'local synthetic verification'};
let pool: pg.Pool;
let container: string;
let started = false;
let dbName: string;
let apiUrl: string;
const raw = {inspectionResult: {indexStatusResult: {verdict: 'PASS', coverageState: 'Submitted and indexed'}}};
const docker = (...args: string[]) => execFileSync('docker', args, {encoding: 'utf8', timeout: 30_000}).trim();
// The fixture is the FULL current chain, not a 0045/0047/0053 subset: a filtered schema would
// prove handlers against a database production will never have. The chain length and the 0057
// checksum are asserted below so this receipt is tied to the exact applied bytes.
describe.skipIf(!enabled)('actual isolated PostgREST + full current chain + actual MCP inspection handlers', () => {
  beforeAll(async () => {
    // Sibling DATA checkout exists only in the local opt-in rehearsal, never on a clean CI runner.
    const {loadMigrations, migrate, MIGRATIONS_DIR} = await import('../../seo-consolidation-data/src/db/migrate.js');
    const approved = JSON.parse(docker('inspect', 'seo-consolidation-audit-db'))[0];
    expect(approved.Name).toBe('/seo-consolidation-audit-db');
    expect(approved.NetworkSettings.Ports['5432/tcp']).toContainEqual({HostIp: '127.0.0.1', HostPort: '55462'});
    dbName = `seo_consolidation_mcp_inspection_${Date.now()}_${randomBytes(3).toString('hex')}`;
    const admin = new pg.Client({connectionString: 'postgres://seo_dev:synthetic_only@localhost:55462/postgres'});
    await admin.connect();
    try {await admin.query(`CREATE DATABASE "${dbName}"`);} finally {await admin.end();}
    const connectionString = `postgres://seo_dev:synthetic_only@localhost:55462/${dbName}`;
    const dir = mkdtempSync(join(tmpdir(), 'seo-inspection-mcp-migrations-'));
    // Retain scratch and DB; no cleanup/drop/delete or other databases touched.
    // Copy EVERY migration: the child must be the same chain the candidate ships, through the
    // real runner, with no legacy DDL subset and no repair of an existing ledger.
    const expected = loadMigrations(MIGRATIONS_DIR);
    for (const migration of expected) {
      copyFileSync(join(MIGRATIONS_DIR, migration.filename), join(dir, migration.filename));
    }
    await migrate({connectionString, dir});
    pool = new pg.Pool({connectionString});
    await pool.query(`INSERT INTO seo_inspection_private.url_inspection_policy(property,last_legacy_possible_at,not_before,rolling_24h_limit,per_minute_limit)
      VALUES($1,now()-interval '49 hours',now()-interval '25 hours',30,30)`, [property]);
    const secret = 'synthetic-inspection-only-jwt-secret-not-for-production';
    container = `seo-consolidation-mcp-inspection-api-${randomBytes(4).toString('hex')}`;
    docker('run','-d','--name',container,'-p','127.0.0.1::3000',
      '-e',`PGRST_DB_URI=postgres://seo_dev:synthetic_only@host.docker.internal:55462/${dbName}`,
      '-e','PGRST_DB_SCHEMAS=seo','-e','PGRST_DB_ANON_ROLE=seo_service',
      '-e','PGRST_DB_TX_END=commit-allow-override','-e',`PGRST_JWT_SECRET=${secret}`,
      'postgrest/postgrest:v12.2.3');
    started = true;
    const inspect = JSON.parse(docker('inspect',container))[0];
    apiUrl = `http://127.0.0.1:${inspect.NetworkSettings.Ports['3000/tcp'][0].HostPort}`;
    const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${enc({alg:'HS256',typ:'JWT'})}.${enc({role:'seo_service',exp:Math.floor(Date.now()/1000)+3600})}`;
    const token = `${unsigned}.${createHmac('sha256',secret).update(unsigned).digest('base64url')}`;
    vi.stubEnv('SEO_INSPECTION_RECOVERY_DIR',mkdtempSync(join(tmpdir(),'seo-inspection-pgrst-recovery-')));
    vi.stubEnv('TTS_DATA_API_URL',apiUrl); vi.stubEnv('TTS_DATA_API_TOKEN',token);
    vi.stubEnv('SEO_DATABASE_URL','postgres://poison@127.0.0.1:1/never');
    vi.stubEnv('DATABASE_URL','postgres://poison@127.0.0.1:1/never');
    let ready = false;
    for (let i=0;i<60;i++) {
      try {const response = await fetch(apiUrl); if (response.ok) {ready=true;break;}} catch {}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    expect(ready).toBe(true);
    google.client.mockResolvedValue({urlInspection: {index: {inspect: google.inspect}}});
    google.inspect.mockImplementation(async ({requestBody}) => {
      // Independent connection proves reserve is COMMITTED before Google transport.
      const rows = (await pool.query('SELECT admitted,property,url,site_id,outcome FROM seo_inspection_private.url_inspection_ledger WHERE property=$1 AND url=$2',[requestBody.siteUrl,requestBody.inspectionUrl])).rows;
      expect(rows.some(r=>r.admitted && r.outcome==='uncertain' && r.site_id===null)).toBe(true);
      return {data: raw};
    });
    // Proof the child is the full chain, not a filtered subset: count and the 0057 checksum.
    const ledger = await pool.query('SELECT filename,checksum FROM ops.schema_migration ORDER BY filename');
    const row0057 = ledger.rows.find((r: {filename: string}) => r.filename.startsWith('0057'));
    const file0057 = expected.find((m) => m.filename.startsWith('0057'));
    expect(ledger.rowCount, 'child must carry the whole current chain').toBe(expected.length);
    expect(row0057?.checksum, '0057 must be applied from the exact reviewed bytes').toBe(file0057?.checksum);
    console.log(JSON.stringify({database:dbName,apiUrl,container,migrationDirectory:dir,ledgerCount:ledger.rowCount,ledger0057:row0057?.checksum}));
  }, 120_000);
  afterAll(async () => {
    if (pool) await pool.end();
    if (started) docker('stop',container); // Own process only; retained container/database are not removed.
    vi.unstubAllEnvs();
  });
  it('actual fluent single reserves committed global unmapped identity and saves exact raw', async () => {
    const requestId = randomUUID();
    const result = await inspectionInspectHandler({siteUrl:property,urls:[url],engine:'google',requestId,context});
    expect(result.content[0].text).toContain('PASS');
    const row = (await pool.query('SELECT * FROM seo_inspection_private.url_inspection_ledger WHERE request_id=$1',[requestId])).rows[0];
    expect(row).toMatchObject({property,url,context,site_id:null,admitted:true,outcome:'success'});
    expect(row.finished_at).not.toBeNull();
    expect((await pool.query('SELECT response FROM seo_inspection_private.url_inspection_raw WHERE request_id=$1',[requestId])).rows[0].response).toEqual(raw);
    const count = google.inspect.mock.calls.length;
    await expect(inspectUrl(property,url,'en-US',undefined,{requestId,context})).rejects.toThrow('replay');
    expect(google.inspect).toHaveBeenCalledTimes(count);
  });
  // `inspection_inspect` is a REGISTERED tool now: the retired inert alias was removed because a
  // registered tool always wins the dispatch, so calling it through the map was the bug. This
  // exercises the registered handler directly and asserts the alias is gone; the map's own
  // precedence regression (legacy-fallback-dispatch) plus this real handler path jointly cover
  // routing. A direct handler call is NOT a wire call, and this test does not claim to be one.
  // `inspection_batch` remains a live legacy alias and is still dispatched through the map below.
  it('registered inspection_inspect and the retained inspection_batch alias share one committed admission path',async()=>{
   expect(legacyFallbackMap.inspection_inspect, 'the inert alias must stay removed').toBeUndefined();
   const requestId=randomUUID();
   const single=await inspectionInspectHandler({siteUrl:property,urls:[url+'/legacy-single'],engine:'google',requestId,context,siteId:null});
   expect(single.content[0].text).toContain('PASS');
   const operationId=randomUUID();
   const args={siteUrl:property,urls:[url+'/legacy-one',url+'/legacy-two'],operationId,context,siteId:null};
   const batch=await legacyFallbackMap.inspection_batch(args);expect(batch.content[0].text).toContain('PASS');
   const count=google.inspect.mock.calls.length;
   const replay=await legacyFallbackMap.inspection_batch({...args,urls:[...args.urls].reverse()});
   expect(replay.content[0].text).toContain('replay');expect(google.inspect).toHaveBeenCalledTimes(count);
   const binding=(await pool.query('select property,url,context,site_id from seo.url_inspection_reservation where request_id=$1',[requestId])).rows[0];
   expect(binding).toEqual({property,url:url+'/legacy-single',context,site_id:null});
  });
  it('binding mismatch in each dimension never dispatches; supplied invalid site is not invented', async () => {
    const requestId = randomUUID();
    await inspectUrl(property,url+'/binding','en-US',undefined,{requestId,context});
    const count = google.inspect.mock.calls.length;
    for (const input of [
      {property: 'sc-domain:other.test', url:url+'/binding', context},
      {property, url:url+'/different', context},
      {property, url:url+'/binding', context:{purpose:'changed'}},
      {property, url:url+'/binding', context,siteId:randomUUID()},
    ]) await expect(inspectUrl(input.property,input.url,'en-US',undefined,{requestId,context:input.context,siteId:input.siteId})).rejects.toThrow('Reservation not confirmed');
    await expect(inspectUrl(property,url,'en-US',undefined,{requestId:randomUUID(),context,siteId:randomUUID()})).rejects.toThrow('Reservation not confirmed');
    expect(google.inspect).toHaveBeenCalledTimes(count);
  });
  it('missing policy and concurrent same identity admit at most once via actual RPC', async () => {
    const count = google.inspect.mock.calls.length;
    await expect(inspectUrl('sc-domain:missing.test','https://missing.test/','en-US',undefined,{requestId:randomUUID(),context})).rejects.toThrow('missing_policy');
    expect(google.inspect).toHaveBeenCalledTimes(count);
    const requestId = randomUUID();
    const results = await Promise.allSettled(Array.from({length:8},()=>inspectUrl(property,url+'/concurrent','en-US',undefined,{requestId,context})));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(google.inspect).toHaveBeenCalledTimes(count+1);
  });
  it('batch retry uses same perURL identities; actual policy denial blocks transport', async () => {
    const operationId = randomUUID();
    const first = await inspectBatch(property,[url+'/one',url+'/two'],'en-US',{operationId,context});
    expect(first.every(r=>r.result)).toBe(true);
    const count = google.inspect.mock.calls.length;
    const again = await inspectBatch(property,[url+'/two',url+'/one'],'en-US',{operationId,context});
    expect(again.every(r=>r.error?.includes('replay'))).toBe(true);
    expect(again[0].requestId).toBe(first[1].requestId);
    expect(google.inspect).toHaveBeenCalledTimes(count);
  });
  it('provider failure spends an uncertain attempt; unavailable finish leaves it spent and raw in thrown error', async () => {
    const uncertainId = randomUUID();
    google.inspect.mockRejectedValueOnce(new Error('synthetic socket loss'));
    await expect(inspectUrl(property,url+'/failure','en-US',undefined,{requestId:uncertainId,context})).rejects.toThrow('uncertain');
    const row = (await pool.query('SELECT outcome,finished_at FROM seo_inspection_private.url_inspection_ledger WHERE request_id=$1',[uncertainId])).rows[0];
    expect(row.outcome).toBe('uncertain'); expect(row.finished_at).not.toBeNull();
    const requestId = randomUUID();
    const realFetch = fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => input.includes('/finish_') ? new Response('{}',{status:503}) : realFetch(input,init));
    try {await expect(inspectUrl(property,url+'/raw-failure','en-US',undefined,{requestId,context})).rejects.toMatchObject({requestId,rawResponse:raw,retryable:false});}
    finally {vi.unstubAllGlobals();}
    const pending = (await pool.query('SELECT outcome,finished_at FROM seo_inspection_private.url_inspection_ledger WHERE request_id=$1',[requestId])).rows[0];
    expect(pending).toEqual({outcome:'uncertain',finished_at:null});
    const count = google.inspect.mock.calls.length;
    await expect(inspectUrl(property,url+'/raw-failure','en-US',undefined,{requestId,context})).rejects.toThrow('replay');
    expect(google.inspect).toHaveBeenCalledTimes(count);
  });
});
