# Changelog

## 0.3.1 — 2026-11-20

### Fix

- **`safe_mode: false` is now actually honored.** `run.sh` extracted the
  option with `jq -r '.safe_mode // true'`, but jq's `//` operator
  substitutes the default on both `null` **and** `false`. That silently
  rewrote `safe_mode: false` to `true`, so writes stayed blocked
  regardless of the UI setting. Fix: extract the raw value and whitelist
  exactly `true` / `false`; everything else (missing key, typo, string
  `"null"`, future schema change) falls back to `true` so write-protection
  continues to fail safe.
- The server now logs the shell-layer value alongside the parsed one:
  `[config] safeMode=... rawSafeMode=...`. If the two ever diverge in a
  future regression the add-on log makes the shell layer the obvious
  suspect.

### Added

- `tests/parse-bool.test.mjs` — exhaustive edge cases for `parseBool`
  (including the `"false"` case that was the symptom).
- `tests/options-parse.test.sh` — verifies the exact shell extraction used
  by `run.sh` against synthetic `/data/options.json` payloads
  (`true`, `false`, missing, null, garbage, numeric).
- `npm test` runs both suites.
- `parseBool` moved to `src/util.js` so the server and the tests share one
  implementation.

## 0.3.0 — 2026-11-18

### Fix

- **Login fix for SolarEdge's 410 Gone.** SolarEdge retired
  `POST /solaredge-apigw/api/login` in November 2026 and moved sign-in to
  AWS Cognito. The add-on now:
  1. Signs in via Cognito `USER_SRP_AUTH`
     (`cognito-idp.eu-central-1.amazonaws.com`, pool
     `eu-central-1_fVUTz39em`, client `ugfnsujd3384sshcjehaphlh3`).
  2. Exchanges the resulting tokens at
     `POST https://monitoring.solaredge.com/services/auth/token?legacy=false`
     for a monitoring-portal session.
  3. Uses the new single-cookie session (`se_monitoring_auth`, Path
     `/services`, HttpOnly, 24 h) for all downstream calls. The old
     CSRF-TOKEN / X-CSRF-TOKEN double-submit has been removed server-side;
     SolarEdge now relies on `SameSite=Strict` + a fixed Origin. The
     client auto-sets `Origin` + `Referer` to
     `https://monitoring.solaredge.com/` on every private-API call.
- The Cloudflare `__cf_bm` and `_cfuvid` cookies are filtered from the
  session jar (they are bot-management, not session).

### Added

- `safe_mode` (default **`true`**) add-on option. In safe mode the write
  endpoints (`/on`, `/off`, `/auto`, `/schedule`, `/activation-state`)
  return HTTP 403 with a human-readable explanation. `/health`, `/devices`,
  and `/status` remain available. This prevents a wrong device id or a
  stray HA automation from switching the boiler before the install has been
  verified.
- `log_level` add-on option (`info` | `debug`). Debug surfaces upstream
  response bodies on error for diagnostics.
- `GET /devices` now also returns a compact `summary` array with
  `reporterId`, `serialNumber`, `name`, `model`, and `activationMode` — so
  you can confirm the boiler's device id directly in the response, without
  digging through the full upstream envelope.
- `npm run inspect-devices` CLI for the same purpose outside HA.
- `npm run syntax-check` to validate all JS files with `node --check`.
- Dedicated `CognitoMfaRequiredError` with a clear message when the
  account has 2FA enabled (the SRP flow cannot proceed in that case).

### Changed

- `SolarEdgeClient.login()` now returns only cookie **names** (not values)
  so callers can log the result safely.
- Error messages for auth failures are more specific:
  `NotAuthorizedException` / `UserNotFoundException` → "Invalid SolarEdge
  username or password"; MFA challenge → explicit MFA-required error;
  everything else carries the Cognito `__type`.

### Security

- No credentials, Cognito tokens, or cookie values are ever written to
  logs. `run.sh` no longer echoes any option values.

### Known limitations

- Accounts with 2FA/MFA enabled are not supported. The Cognito SRP flow
  returns a `SMS_MFA` / `SOFTWARE_TOKEN_MFA` challenge after the password
  verifier and we have no way to answer it headlessly.
- The Cognito pool id and client id are read from SolarEdge's own clients.
  If SolarEdge rotates them, the add-on will fail at `InitiateAuth` with a
  clear error — but will need a code update.
- The official SolarEdge Monitoring API V2 (api-key / OAuth) remains
  read-only and does **not** expose home-automation `activationState`
  endpoints. This add-on continues to rely on the private portal API.

## 0.2.0

See git history. (Pre-Cognito; broken since November 2026.)
