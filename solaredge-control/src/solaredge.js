// SolarEdge monitoring-portal client (UNOFFICIAL / reverse-engineered).
//
// The public API (monitoringapi.solaredge.com / Monitoring API V2) uses API
// keys or OAuth and is read-only — it does NOT expose home-automation
// activationState endpoints. Device-level control for SolarEdge home
// automation (SE-REG boiler relays etc.) only exists on the private portal
// API under monitoring.solaredge.com/services/m/api/homeautomation/v1.0/...
//
// Sign-in flow (as of November 2026):
//
//   1. USER_SRP_AUTH against AWS Cognito (cognito-idp.eu-central-1.amazonaws.com)
//      → Cognito returns { IdToken, AccessToken, RefreshToken, ... }.
//   2. POST https://monitoring.solaredge.com/services/auth/token?legacy=false
//      with those tokens as a JSON body.
//      SolarEdge sets two session cookies on the response:
//        - se_monitoring_auth    (Path=/services,       HttpOnly, 24h)
//        - se_monitoring_refresh (Path=/services/auth,  HttpOnly, 7d)
//      No CSRF-TOKEN cookie and no X-CSRF-TOKEN header anymore — the old
//      double-submit mechanism is gone; SolarEdge now relies on
//      SameSite=Strict + a fixed Origin.
//   3. For every subsequent /services/* request: send se_monitoring_auth
//      back. We also set Origin + Referer so Cloudflare/CSP checks on the
//      write endpoints behave like the official web UI.
//
// The __cf_bm and _cfuvid cookies are Cloudflare bot-management, not part
// of the session — they are filtered out of the jar.

import { cognitoSignIn, CognitoError, CognitoMfaRequiredError } from "./cognito-srp.js";

const DEFAULT_BASE_URL = "https://monitoring.solaredge.com";
const TOKEN_EXCHANGE_PATH = "/services/auth/token?legacy=false";
const SESSION_COOKIE = "se_monitoring_auth";
const DEFAULT_ORIGIN = "https://monitoring.solaredge.com";
const DEFAULT_REFERER = "https://monitoring.solaredge.com/";

// Minimal cookie jar — just name -> value. We don't track domain/path/expiry
// because every request targets the same host.
class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  ingestSetCookieHeaders(setCookieHeaders) {
    for (const raw of setCookieHeaders) {
      const [pair] = raw.split(";");
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!name) continue;
      // Cloudflare bot-management cookie — not part of the session.
      if (name === "__cf_bm" || name === "_cfuvid") continue;
      this.cookies.set(name, value);
    }
  }

  get(name) {
    return this.cookies.get(name);
  }

  names() {
    return [...this.cookies.keys()];
  }

  toHeader() {
    return [...this.cookies.entries()]
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  size() {
    return this.cookies.size;
  }

  clear() {
    this.cookies.clear();
  }
}

export class SolarEdgeAuthError extends Error {
  constructor(message, { status, body, cause } = {}) {
    super(message);
    this.name = "SolarEdgeAuthError";
    this.status = status ?? null;
    this.body = body ?? null;
    if (cause) this.cause = cause;
  }
}

export class SolarEdgeApiError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.name = "SolarEdgeApiError";
    this.status = status ?? null;
    this.body = body ?? null;
  }
}

export class SolarEdgeClient {
  constructor({ baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch } = {}) {
    if (!fetchImpl) {
      throw new Error("No fetch implementation available (need Node 20+).");
    }
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetch = fetchImpl;
    this.jar = new CookieJar();
    this.loggedIn = false;
  }

  // Core request helper: attaches Cookie + Origin/Referer, follows redirects
  // manually so Set-Cookie on every hop is harvested. If a (legacy) CSRF
  // cookie happens to exist, its value is also mirrored into X-CSRF-TOKEN —
  // the current flow doesn't set one, but it costs nothing to be forward-
  // compatible.
  async #request(
    path,
    { method = "GET", headers = {}, body, origin = true, followRedirects = true, maxRedirects = 5 } = {}
  ) {
    let url = path.startsWith("http") ? path : `${this.baseUrl}${path}`;
    let currentMethod = method;
    let currentBody = body;
    let currentHeaders = { ...headers };

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const finalHeaders = { ...currentHeaders };
      if (this.jar.size() > 0) {
        finalHeaders["Cookie"] = this.jar.toHeader();
      }
      if (origin) {
        finalHeaders["Origin"] ??= DEFAULT_ORIGIN;
        finalHeaders["Referer"] ??= DEFAULT_REFERER;
      }
      const csrf = this.jar.get("CSRF-TOKEN");
      if (csrf) finalHeaders["X-CSRF-TOKEN"] = csrf;

      const res = await this.fetch(url, {
        method: currentMethod,
        headers: finalHeaders,
        body: currentBody,
        redirect: "manual",
      });

      const setCookies =
        typeof res.headers.getSetCookie === "function"
          ? res.headers.getSetCookie()
          : [];
      if (setCookies.length) this.jar.ingestSetCookieHeaders(setCookies);

      if (!followRedirects) return res;

      const isRedirect = res.status >= 300 && res.status < 400 && res.headers.has("location");
      if (!isRedirect) return res;

      const location = res.headers.get("location");
      url = new URL(location, url).toString();

      // 301/302/303 on POST → GET without body; 307/308 preserve method+body.
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        currentMethod = "GET";
        currentBody = undefined;
        delete currentHeaders["Content-Type"];
        delete currentHeaders["Content-Length"];
      }
    }

    throw new Error(`Too many redirects while requesting ${path}`);
  }

  async login(username, password) {
    if (!username || !password) {
      throw new SolarEdgeAuthError("Username and password are required.");
    }

    // Reset session before a fresh login.
    this.jar.clear();
    this.loggedIn = false;

    // Step 1: Cognito SRP.
    let tokens;
    try {
      tokens = await cognitoSignIn({ username, password });
    } catch (err) {
      if (err instanceof CognitoMfaRequiredError) {
        throw new SolarEdgeAuthError(err.message, { cause: err });
      }
      if (err instanceof CognitoError) {
        if (err.type === "NotAuthorizedException" || err.type === "UserNotFoundException") {
          throw new SolarEdgeAuthError(
            "Invalid SolarEdge username or password.",
            { status: 401, cause: err }
          );
        }
        throw new SolarEdgeAuthError(
          `Cognito sign-in failed: ${err.message}`,
          { status: err.status, cause: err }
        );
      }
      throw new SolarEdgeAuthError(
        `Cognito sign-in failed: ${err?.message ?? String(err)}`,
        { cause: err }
      );
    }

    // Step 2: exchange Cognito tokens for SolarEdge session cookies.
    const res = await this.#request(TOKEN_EXCHANGE_PATH, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, text/plain, */*",
      },
      body: JSON.stringify({
        id_token: tokens.IdToken,
        access_token: tokens.AccessToken,
        refresh_token: tokens.RefreshToken,
        expires_in: tokens.ExpiresIn,
        token_type: tokens.TokenType,
      }),
    });

    if (res.status >= 400) {
      const text = await safeText(res);
      throw new SolarEdgeAuthError(
        `Token exchange failed (status ${res.status}). ` +
          `Cognito tokens were accepted but SolarEdge rejected the exchange.`,
        { status: res.status, body: text }
      );
    }

    // A successful exchange sets se_monitoring_auth (24h session) and
    // se_monitoring_refresh (7d, scoped to /services/auth).
    if (!this.jar.get(SESSION_COOKIE)) {
      throw new SolarEdgeAuthError(
        `Login succeeded upstream (status ${res.status}) but the ` +
          `${SESSION_COOKIE} cookie is missing. Cookies received: ` +
          `[${this.jar.names().join(", ") || "(none)"}]. SolarEdge may ` +
          `have changed its login flow again.`,
        { status: res.status }
      );
    }

    this.loggedIn = true;

    // Never return raw cookie values — only names, so callers can log safely.
    return { status: res.status, cookies: this.jar.names() };
  }

  isLoggedIn() {
    return this.loggedIn;
  }

  /**
   * PUT the device activation state.
   *
   *   PUT /services/m/api/homeautomation/v1.0/{siteId}/devices/{deviceId}/activationState
   *   Body: { mode: "AUTO" | "MANUAL" | "SCHEDULE", level: number|null, duration: number|null }
   */
  async setDeviceActivationState(siteId, deviceId, { mode, level = null, duration = null }) {
    this.#assertLoggedIn();
    if (!siteId) throw new Error("siteId is required");
    if (!deviceId) throw new Error("deviceId is required");
    if (!mode) throw new Error("mode is required");

    const path = `/services/m/api/homeautomation/v1.0/${encodeURIComponent(
      siteId
    )}/devices/${encodeURIComponent(deviceId)}/activationState`;

    const res = await this.#request(path, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, text/plain, */*",
      },
      body: JSON.stringify({ mode, level, duration }),
    });

    const text = await safeText(res);
    if (res.status >= 400) {
      throw new SolarEdgeApiError(
        `setDeviceActivationState failed (status ${res.status}).`,
        { status: res.status, body: text }
      );
    }

    return parseMaybeJson(text, res.status);
  }

  /**
   * GET the raw site-devices list. Returns the full upstream envelope.
   *
   *   GET /services/m/api/homeautomation/v1.0/sites/{siteId}/devices
   */
  async listSiteDevices(siteId) {
    this.#assertLoggedIn();
    if (!siteId) throw new Error("siteId is required");

    const path = `/services/m/api/homeautomation/v1.0/sites/${encodeURIComponent(
      siteId
    )}/devices`;

    const res = await this.#request(path, {
      method: "GET",
      headers: { "Accept": "application/json, text/plain, */*" },
    });
    const text = await safeText(res);
    if (res.status >= 400) {
      throw new SolarEdgeApiError(
        `listSiteDevices failed (status ${res.status}).`,
        { status: res.status, body: text }
      );
    }
    return parseMaybeJson(text, res.status);
  }

  /**
   * Normalized view of one device's current status.
   *
   * Returns:
   *   { deviceId, siteId, name, model, manufacturer, online, mode, level,
   *     ratedPowerW, estimatedPowerW, measuredPowerW, activeTrigger,
   *     scheduleType, lastUpdated, raw }
   *
   * Note: level-control relays (SMRT-HOT-WTR, SE-REG) don't ship a power
   * meter, so measuredPowerW is typically null. estimatedPowerW mirrors
   * what the SolarEdge app shows: ratedPower × level / 100.
   */
  async getDeviceStatus(siteId, deviceId) {
    const envelope = await this.listSiteDevices(siteId);
    const devices = envelope?.data?.devices ?? envelope?.devices ?? [];
    const dev =
      devices.find((d) => String(d.reporterId) === String(deviceId)) ||
      devices.find((d) => String(d.serialNumber) === String(deviceId));

    if (!dev) {
      throw new SolarEdgeApiError(
        `Device ${deviceId} not found on site ${siteId}. ` +
          `Seen device ids: ${devices.map((d) => d.reporterId).join(", ") || "(none)"}.`,
        { status: 404 }
      );
    }

    const level = Number(dev.status?.level ?? 0);
    const ratedPowerW = dev.config?.ratedPower ?? null;
    const measuredPowerW = dev.status?.activePowerMeter ?? null;
    const estimatedPowerW =
      typeof ratedPowerW === "number" ? Math.round((ratedPowerW * level) / 100) : null;

    return {
      status: 200,
      data: {
        deviceId: String(dev.reporterId ?? deviceId),
        siteId: String(siteId),
        name: dev.name ?? null,
        model: dev.model ?? null,
        manufacturer: dev.manufacturer ?? null,
        online: dev.communicationStatus === "ACTIVE",
        mode: dev.activationMode ?? null,
        level,
        ratedPowerW,
        estimatedPowerW,
        measuredPowerW,
        activeTrigger: dev.status?.activeTrigger ?? null,
        scheduleType: dev.status?.scheduleType ?? null,
        lastUpdated: dev.lastUpdated
          ? new Date(dev.lastUpdated).toISOString()
          : null,
        raw: dev,
      },
    };
  }

  #assertLoggedIn() {
    if (!this.loggedIn) {
      throw new SolarEdgeAuthError(
        "Not logged in. Call client.login(username, password) first."
      );
    }
  }
}

async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function parseMaybeJson(text, status) {
  if (!text) return { status, data: null };
  try {
    return { status, data: JSON.parse(text) };
  } catch {
    return { status, data: text };
  }
}
