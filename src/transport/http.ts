import { createServer, IncomingMessage, ServerResponse } from "http";
import { timingSafeEqual } from "crypto";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { logger } from "../utils/logger.js";

/**
 * Constant-time string compare, so a rejected token leaks nothing about how much
 * of it was correct.
 */
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Static bearer-token auth for the remote transport.
 *
 * Returns true when the request may proceed. When MCP_AUTH_TOKEN is unset the
 * server is open — acceptable for a loopback stdio/dev run, but it refuses to
 * start unauthenticated in production (see index.ts).
 */
function isAuthorised(req: IncomingMessage): boolean {
  const expected = process.env.MCP_AUTH_TOKEN;
  if (!expected) return true;

  const header = req.headers.authorization ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  // Accept the token in a header too, for clients that cannot set Authorization.
  const alt = (req.headers["x-api-key"] as string | undefined)?.trim() ?? "";
  return (bearer !== "" && safeEqual(bearer, expected)) || (alt !== "" && safeEqual(alt, expected));
}

/**
 * Former reporting-dashboard surface.
 *
 * Retired by decision: Maproom is the reporting home. These paths used to answer
 * from the central store behind a separate UI password and cookie. They must be
 * gone for every caller — including one holding a still-valid MCP bearer token —
 * so the check runs before authentication and returns 410 with no data.
 */
const RETIRED_DASHBOARD_PATHS = new Set([
  "/", "/index.html", "/app.js", "/styles.css", "/dashboard", "/login", "/logout",
]);

function isRetiredDashboardPath(pathname: string): boolean {
  return RETIRED_DASHBOARD_PATHS.has(pathname) || pathname.startsWith("/api/");
}

/**
 * Starts a remote HTTP/SSE transport server implementing the MCP 2026-07-28 Specification.
 * Supports stateless header-based routing (Mcp-Method, Mcp-Name).
 */
export function startSseServer(
  createServerInstance: () => McpServer,
  port: number = 3000,
  /**
   * Optional listen host. Production passes nothing, which keeps the existing
   * all-interface bind untouched. Tests pass "127.0.0.1" so an owned test
   * listener cannot accept LAN traffic — a loopback URL alone does not make the
   * socket loopback.
   */
  host?: string,
): Promise<{ close: () => void; address: () => string | { address: string; port: number } | null }> {
  const activeTransports = new Map<string, SSEServerTransport>();

  // Streamable HTTP (`POST /mcp`) alongside the legacy SSE pair.
  //
  // Why both: the SSE transport needs a long-lived GET to hold the stream open
  // and a second POST /messages carrying ?sessionId. Plenty of clients only
  // speak the newer single-endpoint transport, and cannot reach this server at
  // all without it. Adding /mcp costs nothing and removes nothing — /sse and
  // /messages keep working exactly as before for any existing client.
  //
  // /mcp is STATELESS: a fresh McpServer and transport per request, nothing
  // retained between them.
  //
  // It was previously session-based, minting a session id and holding the
  // transport in a Map. That was never about state — tool registration is pure,
  // so two clients get identical behaviour from separate instances. It was a
  // workaround for an SDK constraint: one McpServer binds to one transport, and
  // a shared instance threw "Already connected to a transport" on the second
  // client, unhandled, killing the process. Per-connection instances fixed the
  // crash; the session id came along for the ride.
  //
  // The Map cost more than it bought. It lived in process memory, so every
  // restart invalidated every client's session id and they failed with "Server
  // not initialized" until they reconnected — which made routine deploys
  // disruptive and had to be scheduled around live agents. It also ruled out a
  // second replica or a rolling deploy without sticky sessions, and had no TTL,
  // so a client that vanished without closing leaked an entry for the life of
  // the process.
  //
  // Nothing here needs a session. There is no sampling, no server-initiated
  // notification, and the `input_required` elicitation is a payload returned
  // inside a tool result rather than an elicitation/create request to the
  // client — so no server→client stream is ever opened. That is also why GET
  // and DELETE on /mcp are 405 rather than implemented.
  //
  // /sse and /messages genuinely are session-based and are unchanged.

  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    // Set CORS headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, Mcp-Method, Mcp-Name, Mcp-Session-Id, MCP-Protocol-Version",
    );
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // /health stays open so container and tunnel health checks work without
    // distributing the token; it exposes no data.
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", activeConnections: activeTransports.size }));
      return;
    }

    // Retired dashboard surface: refused before auth so a former UI cookie or a
    // still-valid MCP bearer token cannot read anything through these paths.
    if (isRetiredDashboardPath(url.pathname)) {
      res.writeHead(410, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        error: "The MCP reporting dashboard has been retired. Maproom is the reporting surface.",
      }));
      return;
    }

    if (!isAuthorised(req)) {
      res.writeHead(401, {
        "Content-Type": "application/json",
        "WWW-Authenticate": 'Bearer realm="search-console-mcp"',
      });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (url.pathname === "/mcp") {
      if (req.method !== "POST") {
        // Stateless: there is no server-initiated stream to GET and no session
        // to DELETE, so anything but POST is a client error rather than a 404.
        res.writeHead(405, { "Content-Type": "application/json", Allow: "POST" });
        res.end(JSON.stringify({ error: "Method Not Allowed — use POST /mcp" }));
        return;
      }
      try {
        // sessionIdGenerator: undefined puts the SDK in stateless mode, where a
        // transport must not be reused across requests. Both the server and the
        // transport are therefore built here and discarded when the response
        // ends. Registration is pure, so this is cheap — and it means any
        // request stands alone: no prior initialize, no session id, nothing
        // that a restart or a second replica could invalidate.
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => void transport.close());
        await createServerInstance().connect(transport);
        await transport.handleRequest(req, res);
      } catch (e) {
        const msg = (e as Error).message;
        logger.error(`[MCP HTTP] ${msg}`);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: msg }));
        }
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/sse") {
      // Create new SSE transport endpoint
      const transport = new SSEServerTransport("/messages", res);
      const sessionId = transport.sessionId;

      transport.onclose = () => {
        activeTransports.delete(sessionId);
      };

      try {
        // Its own server instance, for the same reason as /mcp above. Must not
        // be left in activeTransports if connect() throws, or /messages would
        // route to a transport that was never wired up.
        await createServerInstance().connect(transport);
        activeTransports.set(sessionId, transport);
      } catch (e) {
        // Previously unhandled: this threw straight out of the http callback
        // and killed the process whenever a second client connected.
        logger.error(`[MCP SSE] connect failed: ${(e as Error).message}`);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: (e as Error).message }));
        } else {
          res.end();
        }
        return;
      }
      logger.info(`[MCP SSE] Client connected: ${sessionId}`);
      return;
    }

    if (req.method === "POST" && url.pathname === "/messages") {
      const sessionId = url.searchParams.get("sessionId");
      if (!sessionId || !activeTransports.has(sessionId)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid or expired SSE sessionId" }));
        return;
      }

      const transport = activeTransports.get(sessionId)!;
      await transport.handlePostMessage(req, res);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not Found" }));
  });

  return new Promise((resolve) => {
    httpServer.listen(port, host, () => {
      // Report the address that was actually bound, not the one that was asked for:
      // a probe must be able to assert loopback containment from the server itself.
      const bound = httpServer.address();
      const where =
        bound !== null && typeof bound === "object" ? `${bound.address}:${bound.port}` : String(bound);
      logger.info(`🚀 Search Console MCP Server listening on http://${where} (/sse, /mcp)`);
      resolve({
        close: () => {
          // Nothing to detach for /mcp — each request owns its transport and
          // releases it on response close.
          httpServer.close();
        },
        address: () => {
          const bound = httpServer.address();
          if (bound === null || typeof bound === "string") return bound;
          return { address: bound.address, port: bound.port };
        },
      });
    });
  });
}
