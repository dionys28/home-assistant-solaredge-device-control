// Thin HTTP wrapper around SolarEdgeClient for Home Assistant integration.
// Zero external deps — uses only Node 20+ built-ins (http, fetch, crypto).
//
// Endpoints:
//   GET  /health                       -> {status, loggedIn, safeMode}
//   GET  /status                       -> normalized device snapshot
//   GET  /devices                      -> raw site-devices envelope
//   POST /auto                         -> mode: AUTO
//   POST /schedule                     -> mode: SCHEDULE
//   POST /off                          -> mode: MANUAL, level: 0
//   POST /on       {duration?, level?} -> mode: MANUAL, level: 100 (or body)
//   POST /activation-state {mode,...}  -> generic passthrough
//
// Safety: when SAFE_MODE=true (the default), every write-capable endpoint
// returns 403 with a clear explanation. Reads remain open. This keeps a
// misconfiguration or compromised HA automation from accidentally switching
// the boiler during initial setup.
//
// Auth: if API_TOKEN is set, every request to a protected endpoint must
// carry either `Authorization: Bearer <API_TOKEN>` or `X-API-Token:
// <API_TOKEN>`.
//
// Environment variables:
//   PORT, HOST                         — listen address (default 0.0.0.0:8787)
//   API_TOKEN                          — shared secret; strongly recommended
//   SOLAREDGE_USERNAME / _PASSWORD     — SolarEdge portal credentials
//   SOLAREDGE_SITE_ID                  — numeric site id
//   SOLAREDGE_DEVICE_ID                — default device (reporterId)
//   SAFE_MODE                          — "true" (default) | "false"
//   LOG_LEVEL                          — "info" (default) | "debug"

import http from "node:http";
import {
  SolarEdgeClient,
  SolarEdgeAuthError,
  SolarEdgeApiError,
} from "./solaredge.js";
import { parseBool } from "./util.js";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const API_TOKEN = process.env.API_TOKEN || "";
// SAFE_MODE fails safe: anything we can't interpret as a strict boolean
// (missing env var, typo, blank string) keeps the write-protection ON.
const SAFE_MODE = parseBool(process.env.SAFE_MODE, true);
const LOG_LEVEL = (process.env.LOG_LEVEL || "info").toLowerCase();

const {
  SOLAREDGE_USERNAME,
  SOLAREDGE_PASSWORD,
  SOLAREDGE_SITE_ID,
  SOLAREDGE_DEVICE_ID,
} = process.env;

for (const [k, v] of Object.entries({
  SOLAREDGE_USERNAME,
  SOLAREDGE_PASSWORD,
  SOLAREDGE_SITE_ID,
})) {
  if (!v) {
    console.error(`[fatal] Missing env var ${k}`);
    process.exit(1);
  }
}

if (!SOLAREDGE_DEVICE_ID) {
  console.warn(
    "[warn] SOLAREDGE_DEVICE_ID is not set — /status and write endpoints " +
      "require a deviceId override in the request body. Use GET /devices " +
      "(with SAFE_MODE=true, also allowed) to find the right reporterId."
  );
}

if (!API_TOKEN) {
  console.warn(
    "[warn] API_TOKEN is not set — endpoints are UNAUTHENTICATED. OK only " +
      "on trusted networks (e.g. HA add-on internal network)."
  );
}

// The `rawSafeMode` field surfaces what the shell handed us before parseBool
// normalised it. If a user sets safe_mode: false in the add-on config and
// sees `safeMode=true rawSafeMode=true` here, the shell layer is at fault
// (jq's // operator substitutes the default on both null AND false).
console.log(
  `[config] safeMode=${SAFE_MODE} rawSafeMode=${process.env.SAFE_MODE ?? "(unset)"} ` +
    `auth=${API_TOKEN ? "token" : "off"} logLevel=${LOG_LEVEL} ` +
    `site=${SOLAREDGE_SITE_ID} device=${SOLAREDGE_DEVICE_ID || "(unset)"}`
);

// ---------------------------------------------------------------------------
// Session management with auto-relogin

let client = null;
let loginPromise = null;

async function getClient() {
  if (client && client.isLoggedIn()) return client;
  if (loginPromise) return loginPromise;

  loginPromise = (async () => {
    const c = new SolarEdgeClient();
    const info = await c.login(SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD);
    client = c;
    loginPromise = null;
    console.log(
      `[auth] login OK at ${new Date().toISOString()} ` +
        `(cookies=${info.cookies.join(",")})`
    );
    return c;
  })();

  try {
    return await loginPromise;
  } catch (err) {
    loginPromise = null;
    throw err;
  }
}

function invalidateSession() {
  client = null;
}

async function withAutoRelogin(fn) {
  try {
    return await fn(await getClient());
  } catch (err) {
    const status = err?.status;
    if (status === 401 || status === 403 || err instanceof SolarEdgeAuthError) {
      console.warn("[auth] session rejected, re-logging in and retrying once");
      invalidateSession();
      return fn(await getClient());
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// HTTP plumbing

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) throw new HttpError(413, "Request body too large");
    chunks.push(chunk);
  }
  if (total === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
    throw new HttpError(400, "Body must be a JSON object");
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "Invalid JSON body");
  }
}

function checkAuth(req) {
  if (!API_TOKEN) return;
  const auth = req.headers["authorization"];
  const bearer =
    typeof auth === "string" && auth.startsWith("Bearer ")
      ? auth.slice(7)
      : null;
  const headerToken = req.headers["x-api-token"];
  const token =
    bearer || (typeof headerToken === "string" ? headerToken : "");
  if (token !== API_TOKEN) throw new HttpError(401, "Unauthorized");
}

function assertNotSafeMode() {
  if (SAFE_MODE) {
    throw new HttpError(
      403,
      "SAFE_MODE is enabled. Write endpoints (/on, /off, /auto, /schedule, " +
        "/activation-state) are blocked. Set the add-on option " +
        "`safe_mode: false` to enable control after you've verified the " +
        "device-id via GET /devices."
    );
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Route handlers

async function handleSetState(req, payload) {
  checkAuth(req);
  assertNotSafeMode();

  const body = payload ?? (await readJsonBody(req));
  const siteId = body.siteId || SOLAREDGE_SITE_ID;
  const deviceId = body.deviceId || SOLAREDGE_DEVICE_ID;

  if (!deviceId) {
    throw new HttpError(
      400,
      "deviceId is required (set SOLAREDGE_DEVICE_ID or pass it in the body)."
    );
  }

  const result = await withAutoRelogin((c) =>
    c.setDeviceActivationState(siteId, deviceId, {
      mode: body.mode,
      level: body.level ?? null,
      duration: body.duration ?? null,
    })
  );

  console.log(
    `[write] site=${siteId} device=${deviceId} mode=${body.mode} ` +
      `level=${body.level ?? "null"} duration=${body.duration ?? "null"} ` +
      `-> status=${result.status}`
  );

  return { siteId, deviceId, sentAt: new Date().toISOString(), ...result };
}

const routes = [
  {
    method: "GET",
    path: "/health",
    handler: async () => ({
      status: "ok",
      loggedIn: !!client?.isLoggedIn(),
      safeMode: SAFE_MODE,
    }),
  },
  {
    method: "GET",
    path: "/status",
    handler: async (req) => {
      checkAuth(req);
      if (!SOLAREDGE_DEVICE_ID) {
        throw new HttpError(
          400,
          "SOLAREDGE_DEVICE_ID is not set. Use GET /devices to find the " +
            "boiler's reporterId first."
        );
      }
      const result = await withAutoRelogin((c) =>
        c.getDeviceStatus(SOLAREDGE_SITE_ID, SOLAREDGE_DEVICE_ID)
      );
      return { fetchedAt: new Date().toISOString(), ...result };
    },
  },
  {
    method: "GET",
    path: "/devices",
    handler: async (req) => {
      checkAuth(req);
      const result = await withAutoRelogin((c) =>
        c.listSiteDevices(SOLAREDGE_SITE_ID)
      );
      // Convenience: surface a compact list so users can pick the right id.
      const devices =
        result?.data?.devices ?? result?.data?.data?.devices ?? [];
      const summary = devices.map((d) => ({
        reporterId: d.reporterId,
        serialNumber: d.serialNumber,
        name: d.name,
        model: d.model,
        manufacturer: d.manufacturer,
        communicationStatus: d.communicationStatus,
        activationMode: d.activationMode,
        ratedPower: d.config?.ratedPower ?? null,
      }));
      return {
        fetchedAt: new Date().toISOString(),
        summary,
        ...result,
      };
    },
  },
  {
    method: "POST",
    path: "/auto",
    handler: (req) =>
      handleSetState(req, { mode: "AUTO", level: null, duration: null }),
  },
  {
    method: "POST",
    path: "/schedule",
    handler: (req) =>
      handleSetState(req, { mode: "SCHEDULE", level: null, duration: null }),
  },
  {
    method: "POST",
    path: "/off",
    handler: (req) =>
      handleSetState(req, { mode: "MANUAL", level: 0, duration: null }),
  },
  {
    method: "POST",
    path: "/on",
    handler: async (req) => {
      checkAuth(req);
      assertNotSafeMode();
      const body = await readJsonBody(req);
      return handleSetState(req, {
        mode: "MANUAL",
        level: body.level ?? 100,
        duration: body.duration ?? null,
      });
    },
  },
  {
    method: "POST",
    path: "/activation-state",
    handler: async (req) => {
      checkAuth(req);
      assertNotSafeMode();
      const body = await readJsonBody(req);
      if (!body.mode) throw new HttpError(400, "'mode' is required");
      return handleSetState(req, body);
    },
  },
];

// ---------------------------------------------------------------------------
// Server

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const match = routes.find(
    (r) => r.method === req.method && r.path === url.pathname
  );

  if (!match) {
    sendJson(res, 404, {
      error: "Not found",
      method: req.method,
      path: url.pathname,
    });
    return;
  }

  try {
    const result = await match.handler(req);
    sendJson(res, 200, result);
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message });
      return;
    }
    if (err instanceof SolarEdgeAuthError) {
      sendJson(res, 502, {
        error: "Upstream auth failed",
        detail: err.message,
        upstreamStatus: err.status ?? null,
      });
      return;
    }
    if (err instanceof SolarEdgeApiError) {
      sendJson(res, 502, {
        error: "Upstream API error",
        detail: err.message,
        upstreamStatus: err.status ?? null,
        upstreamBody: LOG_LEVEL === "debug" ? err.body : null,
      });
      return;
    }
    console.error("[500]", err?.message || err);
    sendJson(res, 500, {
      error: "Internal server error",
      detail: String(err?.message || err),
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `[ready] solaredge-control listening on http://${HOST}:${PORT} ` +
      `(safeMode=${SAFE_MODE})`
  );
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log(`[shutdown] received ${sig}`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
