import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { startSseServer } from "../src/transport/http.js";

/**
 * The MCP reporting dashboard is retired: Maproom is the reporting surface.
 *
 * These assertions are about the packaged HTTP surface, not about helper modules:
 * formerly served dashboard paths must answer 410 for every caller — including one
 * holding a still-valid MCP bearer token or the former UI password — while the MCP
 * transports, bearer auth and /health keep working unchanged.
 */

const TOKEN = "synthetic-retirement-test-token";
const FORMER_UI_PASSWORD = "synthetic-former-ui-password";
let running: { close: () => void; address: () => string | { address: string; port: number } | null } | null = null;
const saved: Record<string, string | undefined> = {};
let base = "";

async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = createServer();
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", () => {
            const address = probe.address();
            if (!address || typeof address === "string") return reject(new Error("no port"));
            probe.close(() => resolve(address.port));
        });
    });
}

beforeAll(async () => {
    for (const key of ['MCP_AUTH_TOKEN', 'UI_PASSWORD', 'UI_SESSION_SECRET', 'SEO_DATABASE_URL', 'DATABASE_URL']) {
        saved[key] = process.env[key];
    }
    process.env.MCP_AUTH_TOKEN = TOKEN;
    // Former dashboard credentials remain present in the environment on purpose:
    // they must buy nothing.
    process.env.UI_PASSWORD = FORMER_UI_PASSWORD;
    process.env.UI_SESSION_SECRET = "synthetic-former-session-secret";
    process.env.SEO_DATABASE_URL = "postgres://poison:poison@127.0.0.1:1/poison";
    process.env.DATABASE_URL = "postgres://poison:poison@127.0.0.1:1/poison";
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    // Bind the owned test listener to loopback explicitly: the URL being 127.0.0.1
    // says nothing about the socket, which would otherwise accept LAN traffic.
    running = await startSseServer(() => new McpServer({ name: "retirement-test", version: "0.0.0" }), port, "127.0.0.1");
    const bound = running.address();
    if (bound === null || typeof bound === 'string' || bound.address !== '127.0.0.1') {
        throw new Error('retirement test listener must bind 127.0.0.1, got ' + JSON.stringify(bound));
    }
});

afterAll(() => {
    running?.close();
    for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

const call = (path: string, init: RequestInit = {}) =>
    fetch(base + path, { redirect: "manual", ...init });

describe("retired dashboard surface", () => {
    const retiredPaths = [
        "/", "/index.html", "/app.js", "/styles.css", "/dashboard",
        "/api/sites", "/api/site?siteUrl=synthetic.example", "/api/sync-state",
    ];

    for (const path of retiredPaths) {
        it(`answers 410 for ${path}, for anonymous and for a valid bearer`, async () => {
            for (const headers of [{}, { Authorization: `Bearer ${TOKEN}` }]) {
                const res = await call(path, { headers });
                expect(res.status, `${path} ${JSON.stringify(headers)}`).toBe(410);
                expect(res.headers.get("set-cookie")).toBeNull();
                const body = await res.json();
                expect(body.error).toContain("retired");
                // No measurement data may leak through a retired path.
                expect(body).not.toHaveProperty("sites");
                expect(body).not.toHaveProperty("trend");
            }
        });
    }

    it("refuses a former UI login and issues no session cookie", async () => {
        const res = await call("/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: FORMER_UI_PASSWORD }),
        });
        expect(res.status).toBe(410);
        expect(res.headers.get("set-cookie")).toBeNull();
    });

    it("ignores a forged former session cookie", async () => {
        const res = await call("/api/sites", { headers: { Cookie: "sc_session=synthetic-forged" } });
        expect(res.status).toBe(410);
    });
});

describe("preserved MCP surface", () => {
    it("keeps /health open and data-free", async () => {
        const res = await call("/health");
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ status: "ok" });
    });

    it("rejects anonymous and wrong-bearer /mcp, allows the valid bearer", async () => {
        const body = JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "retirement-test", version: "0" } },
        });
        const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

        expect((await call("/mcp", { method: "POST", headers, body })).status).toBe(401);
        expect((await call("/mcp", { method: "POST", headers: { ...headers, Authorization: "Bearer wrong" }, body })).status).toBe(401);
        const ok = await call("/mcp", { method: "POST", headers: { ...headers, Authorization: `Bearer ${TOKEN}` }, body });
        expect(ok.status).toBe(200);
        expect(await ok.text()).toContain("result");
    });

    it("still distinguishes method errors and unknown paths from the retired surface", async () => {
        // GET /mcp is a method error, not a retirement: the route exists.
        expect((await call("/mcp", { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(405);
        expect((await call("/nope", { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
        expect((await call("/sse")).status).toBe(401);
    });
});
