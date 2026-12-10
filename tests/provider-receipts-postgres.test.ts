import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  executeDataForSeoRequest,
  getDataForSeoReceipt,
  getDataForSeoRequest,
  ProviderRequestUncertainError,
  type ProviderRequest,
  type ProviderWrite,
  type ProviderTransport,
} from "../src/dataforseo/receipts.js";
import {
  centralWrite,
  closeCentralWriter,
} from "../src/store/central-writer.js";
import { call, accountBalance } from "../src/dataforseo/client.js";
const target = process.env.PROVIDER_RECEIPT_TEST_DATABASE_URL;
if (
  target &&
  (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(target).hostname) ||
    !new URL(target).pathname.startsWith("/seo_consolidation_profiles_"))
)
  throw new Error(
    "Use only dedicated synthetic loopback profile/provider database",
  );
const success =
  '{"status_code":20000,"cost":0.000000123456789,"tasks":[{"id":"synthetic-task-id","status_code":20000,"cost":0.000000123456789,"result":[{"keyword":"synthetic","search_volume":0}]}]}';
const bytes = (text: string) => new TextEncoder().encode(text);
describe.skipIf(!target)(
  "central paid request receipts with synthetic transport and real Postgres",
  () => {
    const client = new pg.Client({ connectionString: target });
    let input: ProviderRequest;
    const env = {
      url: process.env.SEO_DATABASE_URL,
      login: process.env.DATAFORSEO_LOGIN,
      password: process.env.DATAFORSEO_PASSWORD,
    };
    beforeAll(async () => {
      process.env.SEO_DATABASE_URL = target;
      await closeCentralWriter();
      await client.connect();
    });
    afterAll(async () => {
      vi.unstubAllGlobals();
      await client.end();
      await closeCentralWriter();
      for (const [key, value] of Object.entries({
        SEO_DATABASE_URL: env.url,
        DATAFORSEO_LOGIN: env.login,
        DATAFORSEO_PASSWORD: env.password,
      }))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    });
    beforeEach(() => {
      vi.unstubAllGlobals();
      input = {
        operationId: randomUUID(),
        endpoint: "/keywords_data/google_ads/search_volume/live",
        task: {
          keywords: [`synthetic-${randomUUID()}`],
          location_name: "New Zealand",
          language_name: "English",
        },
        context: {
          kind: "global-research",
          purpose: "Synthetic isolated native-receipt test",
        },
      };
    });
    it("commits intent before transport, stores private exact bytes/cost and replays without a second request", async () => {
      const transport = vi.fn<ProviderTransport>(async (request) => {
        const held = (
          await client.query(
            "SELECT phase FROM seo_private.provider_request_event WHERE operation_id=$1",
            [request.operationId],
          )
        ).rows;
        expect(held).toEqual([{ phase: "dispatch-intent" }]);
        expect(request.body).toBe(JSON.stringify([input.task]));
        return { httpStatus: 200, body: bytes(success) };
      });
      const first = await executeDataForSeoRequest(input, { transport });
      expect(first).toMatchObject({
        replayed: false,
        receipt: {
          status: "succeeded",
          costUsdExact: "0.000000123456789",
          providerTaskId: "synthetic-task-id",
        },
      });
      expect(
        await executeDataForSeoRequest(input, { transport }),
      ).toMatchObject({ replayed: true, receipt: { status: "succeeded" } });
      expect(transport).toHaveBeenCalledTimes(1);
      const event = (
        await client.query(
          "SELECT cost_usd::text,response_body FROM seo_private.provider_request_event WHERE operation_id=$1 AND phase='response'",
          [input.operationId],
        )
      ).rows[0];
      expect(event.cost_usd).toBe("0.000000123456789");
      expect(event.response_body).toEqual(Buffer.from(success));
      expect(
        (
          await client.query(
            "SELECT site_id FROM seo_private.provider_request WHERE operation_id=$1",
            [input.operationId],
          )
        ).rows[0].site_id,
      ).toBeNull();
      expect(
        (await getDataForSeoReceipt(input.operationId))?.receipt.costUsdExact,
      ).toBe("0.000000123456789");
      expect(await getDataForSeoRequest(input.operationId)).toEqual(input);
    });
    it("rejects changed endpoint, task and context binding for an existing operation without dispatch", async () => {
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      await executeDataForSeoRequest(input, { transport });
      for (const request of [
        {
          ...input,
          endpoint: "/backlinks/summary/live",
          task: { target: "synthetic.example", internal_list_limit: 1 },
        },
        { ...input, task: { ...input.task, keywords: ["different"] } },
        {
          ...input,
          context: { kind: "global-research" as const, purpose: "different" },
        },
      ])
        await expect(
          executeDataForSeoRequest(request, { transport }),
        ).rejects.toThrow("already bound");
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("concurrent replay of a live operation returns in-flight uncertainty without duplicate charge", async () => {
      let release!: () => void;
      let started!: () => void;
      const began = new Promise<void>((r) => {
        started = r;
      });
      const wait = new Promise<void>((r) => {
        release = r;
      });
      const transport = vi.fn(async () => {
        started();
        await wait;
        return { httpStatus: 200, body: bytes(success) };
      });
      const first = executeDataForSeoRequest(input, { transport });
      await began;
      const concurrent = await executeDataForSeoRequest(input, { transport });
      expect(concurrent).toMatchObject({
        replayed: true,
        receipt: { status: "uncertain" },
      });
      release();
      expect((await first).receipt.status).toBe("succeeded");
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("network timeout stays uncertain, blocks a new-id retry of the same paid payload, and preserves the old operation id", async () => {
      const transport = vi.fn(async () => {
        throw new Error("Synthetic socket timeout after dispatch");
      });
      const first = await executeDataForSeoRequest(input, { transport });
      expect(first.receipt).toMatchObject({
        status: "uncertain",
        operationId: input.operationId,
        costUsdExact: null,
      });
      expect(
        (await executeDataForSeoRequest(input, { transport })).replayed,
      ).toBe(true);
      await expect(
        executeDataForSeoRequest(
          {
            ...input,
            operationId: randomUUID(),
            context: {
              kind: "global-research",
              purpose:
                "Changed context must not bypass unresolved paid payload",
            },
          },
          { transport },
        ),
      ).rejects.toMatchObject({
        name: "ProviderRequestUncertainError",
        operationId: input.operationId,
        retryable: false,
      });
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("retains exact costs and full envelopes on task/envelope/HTTP errors, then replays their stored status", async () => {
      for (const [httpStatus, body] of [
        [
          200,
          '{"status_code":20000,"cost":0.000001,"tasks":[{"id":"failed-task","status_code":40000,"cost":0.000001,"result":null}]}',
        ],
        [200, '{"status_code":40000,"cost":0.000001,"tasks":[]}'],
        [503, '{"cost":0.000001,"message":"synthetic service error"}'],
      ] as const) {
        const request = {
          ...input,
          operationId: randomUUID(),
          task: { ...input.task, keywords: [randomUUID()] },
        };
        const transport = vi.fn(async () => ({
          httpStatus,
          body: bytes(body),
        }));
        expect(
          (await executeDataForSeoRequest(request, { transport })).receipt,
        ).toMatchObject({ status: "provider-error", costUsdExact: "0.000001" });
        expect(
          (await executeDataForSeoRequest(request, { transport })).receipt
            .status,
        ).toBe("provider-error");
        expect(transport).toHaveBeenCalledTimes(1);
      }
    });
    it("missing cost remains unknown and invalid UTF-8/NUL bytes are durably retained", async () => {
      const noCost = success.replace(/"cost":0\.000000123456789,/g, "");
      const first = await executeDataForSeoRequest(input, {
        transport: async () => ({ httpStatus: 200, body: bytes(noCost) }),
      });
      expect(first.receipt).toMatchObject({
        status: "uncertain",
        costUsdExact: null,
        chargeState: "unknown",
      });
      const invalid = {
        ...input,
        operationId: randomUUID(),
        task: { ...input.task, keywords: [randomUUID()] },
      };
      const raw = new Uint8Array([0xff, 0x00, 0x01]);
      expect(
        (
          await executeDataForSeoRequest(invalid, {
            transport: async () => ({ httpStatus: 200, body: raw }),
          })
        ).receipt.status,
      ).toBe("uncertain");
      const stored = (
        await client.query(
          "SELECT response_body FROM seo_private.provider_request_event WHERE operation_id=$1 AND phase='response'",
          [invalid.operationId],
        )
      ).rows[0].response_body;
      expect(stored).toEqual(Buffer.from(raw));
    });
    it("actual Postgres response INSERT failure records uncertainty without issuing another provider request", async () => {
      let n = 0;
      const write: ProviderWrite = (work) =>
        centralWrite(async (c) => {
          if (++n === 2) await c.query("SET TRANSACTION READ ONLY");
          return work(c);
        });
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      const answer = await executeDataForSeoRequest(input, {
        transport,
        write,
      });
      expect(answer.receipt).toMatchObject({
        status: "uncertain",
        costUsdExact: "0.000000123456789",
        chargeState: "reported",
      });
      const phases = (
        await client.query(
          "SELECT phase FROM seo_private.provider_request_event WHERE operation_id=$1 ORDER BY recorded_at",
          [input.operationId],
        )
      ).rows.map((r) => r.phase);
      expect(phases).toEqual(["dispatch-intent", "uncertain"]);
      expect(
        (await executeDataForSeoRequest(input, { transport })).receipt.status,
      ).toBe("uncertain");
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("lost response COMMIT acknowledgement is recovered by readback rather than another paid call", async () => {
      let n = 0;
      const write: ProviderWrite = async (work) => {
        const count = ++n;
        const v = await centralWrite(work);
        if (count === 2) throw new Error("Synthetic lost COMMIT ack");
        return v;
      };
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      expect(
        (await executeDataForSeoRequest(input, { transport, write })).receipt
          .status,
      ).toBe("succeeded");
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("persistent post-dispatch store failure throws an uncertainty error carrying the stable id; later replay sees durable intent", async () => {
      let n = 0;
      const write: ProviderWrite = (work) => {
        if (++n > 1)
          return Promise.reject(new Error("Synthetic persistent store outage"));
        return centralWrite(work);
      };
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      await expect(
        executeDataForSeoRequest(input, { transport, write }),
      ).rejects.toMatchObject({
        name: "ProviderRequestUncertainError",
        operationId: input.operationId,
        retryable: false,
      });
      expect(
        (await getDataForSeoReceipt(input.operationId))?.receipt.status,
      ).toBe("uncertain");
      expect(
        (await executeDataForSeoRequest(input, { transport })).replayed,
      ).toBe(true);
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("unsafe provider metadata still stores original raw response and exact known envelope cost", async () => {
      const raw = JSON.stringify({
        status_code: 20000,
        cost: 0.01,
        tasks: [
          { id: "\uD800", status_code: 20000, cost: "\u0000", result: [] },
        ],
      });
      // This reproduces the original persistence boundary failure directly.
      await expect(
        client.query("SELECT $1::jsonb", [
          {
            providerTaskId: "\uD800",
            costEvidence: { taskLexemes: ["\u0000"] },
          },
        ]),
      ).rejects.toThrow();
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(raw),
      }));
      const answer = await executeDataForSeoRequest(input, { transport });
      expect(answer.receipt).toMatchObject({
        status: "succeeded",
        costUsdExact: "0.01",
        providerTaskId: null,
      });
      const held = (
        await client.query(
          "SELECT cost_usd::text,response_body FROM seo_private.provider_request_event WHERE operation_id=$1 AND phase='response'",
          [input.operationId],
        )
      ).rows[0];
      expect(held.cost_usd).toBe("0.01");
      expect(held.response_body).toEqual(Buffer.from(raw));
      expect(
        (await executeDataForSeoRequest(input, { transport })).replayed,
      ).toBe(true);
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("a forged slash key cannot create a zero-cost success or permit a new-id retry", async () => {
      const raw =
        '{"status_code":20000,"tasks/0/cost":0,"tasks":[{"status_code":20000,"result":[]}]}';
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(raw),
      }));
      expect(
        (await executeDataForSeoRequest(input, { transport })).receipt,
      ).toMatchObject({ status: "uncertain", costUsdExact: null });
      await expect(
        executeDataForSeoRequest(
          { ...input, operationId: randomUUID() },
          { transport },
        ),
      ).rejects.toBeInstanceOf(ProviderRequestUncertainError);
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("binds the complete high-level manifest and canonicalises distinct Unicode keys deterministically", async () => {
      input.context = {
        kind: "global-research",
        purpose: "Synthetic root operation",
        manifest: {
          site: "synthetic.example",
          targets: ["one.example", "two.example"],
          é: 1,
          "e\u0301": 2,
        },
      };
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      await executeDataForSeoRequest(input, { transport });
      expect(
        (
          await executeDataForSeoRequest(
            {
              ...input,
              context: {
                ...input.context,
                manifest: {
                  "e\u0301": 2,
                  é: 1,
                  targets: ["one.example", "two.example"],
                  site: "synthetic.example",
                },
              },
            },
            { transport },
          )
        ).replayed,
      ).toBe(true);
      await expect(
        executeDataForSeoRequest(
          {
            ...input,
            context: {
              ...input.context,
              manifest: {
                site: "synthetic.example",
                targets: ["one.example", "new-unapproved.example"],
                é: 1,
                "e\u0301": 2,
              },
            },
          },
          { transport },
        ),
      ).rejects.toThrow("already bound");
      expect(transport).toHaveBeenCalledTimes(1);
    });
    it("preflight failure and missing explicit market/context prevents any transport or durable dispatch", async () => {
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      await expect(
        executeDataForSeoRequest(input, {
          transport,
          beforeIntent: () => {
            throw new Error("Synthetic credentials unavailable");
          },
        }),
      ).rejects.toThrow("credentials");
      await expect(
        executeDataForSeoRequest(
          { ...input, task: { keywords: ["no market"] } },
          { transport },
        ),
      ).rejects.toThrow("explicit provider location");
      await expect(
        executeDataForSeoRequest({ ...input, operationId: "" }, { transport }),
      ).rejects.toThrow("stable UUID");
      expect(transport).not.toHaveBeenCalled();
      expect(await getDataForSeoReceipt(input.operationId)).toBeNull();
    });
    it("requires real existing site/core/keyword identity and exact market for site-context requests", async () => {
      const domain = `provider-${randomUUID()}.example`,
        siteUrl = `sc-domain:${domain}`;
      const org = (
        await client.query(
          "INSERT INTO core.organisations(name) VALUES('Synthetic provider site') RETURNING id",
        )
      ).rows[0].id;
      const did = (
        await client.query(
          "INSERT INTO core.domains(name,organisation_id) VALUES($1,$2) RETURNING id",
          [domain, org],
        )
      ).rows[0].id;
      const sid = (
        await client.query(
          "INSERT INTO seo.site(domain_id,gsc_property,default_archetype) VALUES($1,$2,'national') RETURNING id",
          [did, siteUrl],
        )
      ).rows[0].id;
      const q = String((input.task.keywords as string[])[0]);
      const kid = (
        await client.query(
          "INSERT INTO seo.keyword(site_id,query) VALUES($1,$2) RETURNING id",
          [sid, q],
        )
      ).rows[0].id;
      const context = {
        kind: "site" as const,
        siteId: sid,
        siteUrl,
        domainId: did,
        organisationId: org,
        market: { location_name: "New Zealand", language_name: "English" },
        keywordIds: { [q]: kid },
      };
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      await expect(
        executeDataForSeoRequest(
          { ...input, context: { ...context, siteId: randomUUID() } },
          { transport },
        ),
      ).rejects.toThrow("mapping");
      await expect(
        executeDataForSeoRequest(
          {
            ...input,
            context: { ...context, keywordIds: { [q]: randomUUID() } },
          },
          { transport },
        ),
      ).rejects.toThrow("keyword/site");
      expect(transport).not.toHaveBeenCalled();
      const answer = await executeDataForSeoRequest(
        { ...input, context },
        { transport },
      );
      expect(answer.receipt.status).toBe("succeeded");
      expect(
        (
          await client.query(
            "SELECT site_id FROM seo_private.provider_request WHERE operation_id=$1",
            [input.operationId],
          )
        ).rows[0].site_id,
      ).toBe(sid);
      expect(
        (
          await client.query(
            "SELECT count(*) FROM seo.obs_keyword_metrics WHERE site_id=$1",
            [sid],
          )
        ).rows[0].count,
      ).toBe("0");
    });
    it("operates with the intended seo_service grants without API exposure or DDL privileges", async () => {
      const write: ProviderWrite = (work) =>
        centralWrite(async (c) => {
          await c.query("SET LOCAL ROLE seo_service");
          return work(c);
        });
      const answer = await executeDataForSeoRequest(input, {
        transport: async () => ({ httpStatus: 200, body: bytes(success) }),
        write,
      });
      expect(answer.receipt.status).toBe("succeeded");
      expect(
        (
          await client.query(
            "SELECT has_schema_privilege('seo_service','seo_private','CREATE') ok",
          )
        ).rows[0].ok,
      ).toBe(false);
      for (const role of ["web_anon", "api_user", "maproom_service"])
        expect(
          (
            await client.query("SELECT has_schema_privilege($1,$2,$3) ok", [
              role,
              "seo_private",
              "USAGE",
            ])
          ).rows[0].ok,
        ).toBe(false);
    });
    it("client refuses unported wrappers before credentials/network and explicitly refuses old account-balance blending", async () => {
      const network = vi.fn();
      vi.stubGlobal("fetch", network);
      await expect(call(input.endpoint, input.task)).rejects.toThrow(
        "stable operationId",
      );
      await expect(accountBalance()).rejects.toThrow("cutover");
      expect(network).not.toHaveBeenCalled();
    });
    it("ported client uses synthetic transport, then replay succeeds with provider credentials removed", async () => {
      process.env.DATAFORSEO_LOGIN = "synthetic-only";
      process.env.DATAFORSEO_PASSWORD = "synthetic-only";
      const network = vi.fn(async () => new Response(success, { status: 200 }));
      vi.stubGlobal("fetch", network);
      const opts = { operationId: input.operationId, context: input.context };
      expect(await call(input.endpoint, input.task, opts)).toMatchObject({
        costUsdExact: "0.000000123456789",
        replayed: false,
      });
      delete process.env.DATAFORSEO_LOGIN;
      delete process.env.DATAFORSEO_PASSWORD;
      expect(await call(input.endpoint, input.task, opts)).toMatchObject({
        operationId: input.operationId,
        replayed: true,
      });
      expect(network).toHaveBeenCalledTimes(1);
      const held = (
        await client.query(
          "SELECT request_body,request_context FROM seo_private.provider_request WHERE operation_id=$1",
          [input.operationId],
        )
      ).rows[0];
      expect(JSON.stringify(held)).not.toContain("synthetic-only");
      expect(JSON.stringify(held)).not.toContain("Authorization");
    });
    it("missing central configuration fails before transport with no legacy database fallback", async () => {
      await closeCentralWriter();
      delete process.env.SEO_DATABASE_URL;
      const transport = vi.fn(async () => ({
        httpStatus: 200,
        body: bytes(success),
      }));
      try {
        await expect(
          executeDataForSeoRequest(input, { transport }),
        ).rejects.toThrow("SEO_DATABASE_URL");
        expect(transport).not.toHaveBeenCalled();
      } finally {
        process.env.SEO_DATABASE_URL = target;
      }
    });
  },
);
