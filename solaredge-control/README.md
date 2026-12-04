# SolarEdge Device Control (Home Assistant add-on, v0.3.0)

Unofficial local HTTP wrapper around SolarEdge's private monitoring-portal
API, so Home Assistant can read and (optionally) control a SolarEdge
home-automation device — typically an SE-REG boiler / SMRT-HOT-WTR relay.

> **This is reverse-engineered and unofficial.** SolarEdge changed its
> login in November 2026 (see [CHANGELOG](CHANGELOG.md)); the next change
> will break this again.

## What's new in 0.3.0

- Login rewritten to use AWS Cognito (`USER_SRP_AUTH`) + the new
  `POST /services/auth/token?legacy=false` exchange endpoint. The old
  `/solaredge-apigw/api/login` returns 410 and no longer works.
- Switched to SolarEdge's new single-cookie session (`se_monitoring_auth`)
  — the old `CSRF-TOKEN` / `X-CSRF-TOKEN` double-submit is no longer
  issued and no longer required.
- `safe_mode` option (default **on**): reads are open, writes return 403
  until you explicitly disable it.
- Cleaner error messages, stricter log hygiene (no secrets, ever),
  compact device list in `GET /devices`.

## Endpoints

| Method + path          | Purpose                                             | Blocked by `safe_mode` |
| ---------------------- | --------------------------------------------------- | ---------------------- |
| `GET  /health`         | Liveness + `{loggedIn, safeMode}`                   | no                     |
| `GET  /devices`        | All devices on the site (incl. compact `summary`)   | no                     |
| `GET  /status`         | Normalized snapshot of the configured device        | no                     |
| `POST /auto`           | `mode: AUTO`                                        | **yes**                |
| `POST /schedule`       | `mode: SCHEDULE`                                    | **yes**                |
| `POST /off`            | `mode: MANUAL, level: 0`                            | **yes**                |
| `POST /on`             | `mode: MANUAL, level: 100` (overridable via body)   | **yes**                |
| `POST /activation-state` | Generic passthrough (mode + optional level/duration) | **yes**              |

If `api_token` is set, every request must carry either
`Authorization: Bearer <token>` or `X-API-Token: <token>`.

## Options

| Option                 | Type   | Default  | Description                                                 |
| ---------------------- | ------ | -------- | ----------------------------------------------------------- |
| `solaredge_username`   | string | —        | Portal login email.                                         |
| `solaredge_password`   | secret | —        | Portal password.                                            |
| `solaredge_site_id`    | string | —        | Numeric site id (from the portal URL).                      |
| `solaredge_device_id`  | string | *(opt)*  | `reporterId` of the device to control.                      |
| `api_token`            | secret | —        | Shared secret HA sends on every request. Strongly recommended. |
| `port`                 | port   | `8787`   | Listen port.                                                |
| `safe_mode`            | bool   | `true`   | Block write endpoints. Flip to `false` after verification.  |
| `log_level`            | enum   | `info`   | `info` or `debug`. Debug exposes upstream error bodies.     |

## Installation as a local add-on

The add-on is designed to be dropped into HA OS's local-add-ons folder.

1. Copy the entire `solaredge-control/` folder (this directory) to
   `/addons/solaredge_control/` on your HA host — e.g. via Samba share
   (`\\homeassistant\addons\`) or SSH.
2. In Home Assistant: **Settings → Add-ons → Store → ⋮ → Check for updates**.
3. The add-on appears under **Local add-ons** as "SolarEdge Device Control"
   v0.3.0. Install it.
4. On the **Configuration** tab, fill in `solaredge_username`,
   `solaredge_password`, `solaredge_site_id`, and `api_token`. Leave
   `solaredge_device_id` empty for now. Keep `safe_mode: true`.
5. Start the add-on and watch the log.

## Verifying the install (safe, read-only)

All of the following are permitted while `safe_mode: true` is set.

### 1. Does login work?

```
curl http://homeassistant.local:8787/health \
  -H "Authorization: Bearer <api_token>"
```

Expected on first call: `{"status":"ok","loggedIn":false,"safeMode":true}`.
`/health` itself doesn't force a login; use `/devices` for that.

### 2. Which device is the boiler?

```
curl http://homeassistant.local:8787/devices \
  -H "Authorization: Bearer <api_token>" | jq '.summary'
```

Expected: an array of devices with `reporterId`, `name`, `model`, and
`activationMode`. Find the one that's your boiler (model typically
contains `SMRT-HOT-WTR` or similar; name whatever you set in the portal).
Copy its `reporterId`.

Then update the add-on option `solaredge_device_id` with that number and
restart the add-on.

### 3. Does the status pipeline work?

```
curl http://homeassistant.local:8787/status \
  -H "Authorization: Bearer <api_token>" | jq '.data'
```

Expected: `{deviceId, name, online, mode, level, ratedPowerW, estimatedPowerW, ...}`.

If all three steps pass, the integration is working for reads. Hook
`/status` and `/devices` up to HA `rest:` sensors as usual.

## Enabling control (writes)

Only after reads look correct:

1. Set `safe_mode: false` in the add-on options and restart.
2. Verify once with a no-op:
   ```
   curl -X POST http://homeassistant.local:8787/auto \
     -H "Authorization: Bearer <api_token>"
   ```
   This asks SolarEdge to set the device back to its scheduler-controlled
   `AUTO` mode — safe if your schedule is already correct.
3. Wire up `rest_command` entries in HA for `/on`, `/off`, `/auto` etc.

## Local development (outside HA)

Requires Node 20+.

```bash
cp .env.example .env
# fill in credentials, site id, and leave SOLAREDGE_DEVICE_ID empty first

npm run login-test       # login only, no writes, no reads of device data
npm run inspect-devices  # list devices → copy reporterId into .env
npm start                # prints normalized status
npm run serve            # runs the same HTTP server as the add-on
```

To test writes locally you must also set `SAFE_MODE=false` in `.env`.

## Troubleshooting

### `502 Upstream auth failed — Invalid SolarEdge username or password.`

Cognito rejected the password (`NotAuthorizedException`). Try the web UI
with the same credentials; if the web UI also fails, reset the password.

### `502 Upstream auth failed — Cognito requires an additional ... challenge`

The account has 2FA/MFA enabled. The SRP flow cannot answer MFA headlessly.
Either disable MFA on this account or create a secondary portal user
without MFA for the add-on.

### `502 Upstream auth failed — Token exchange failed (status ...).`

Cognito accepted the login but SolarEdge rejected the token exchange. This
usually means SolarEdge has changed the exchange endpoint again — check for
a newer version of the add-on, or open an issue. Nothing to configure.

### `502 Upstream API error — listSiteDevices failed (status 403 / 404).`

- 403: the session cookies didn't make it through (Cloudflare block, or
  the account doesn't have access to this site). Re-check `site_id`.
- 404: the site id is wrong.

### `/status` returns `Device ... not found on site ...`

The configured `solaredge_device_id` doesn't exist on this site. Use
`GET /devices` to re-check the `reporterId`.

## Scope and limitations

- **Reads work, writes depend on SolarEdge.** The write path uses the same
  private `activationState` endpoint SolarEdge's own web UI calls. If
  SolarEdge adds CAPTCHA to Cognito or changes the endpoint, writes may
  break while reads continue. The add-on will surface the upstream status
  verbatim.
- **No official API path exists for boiler control.** The Monitoring API
  V2 (api.solaredge.com / `X-API-Key`) is read-only with respect to home
  automation. It does not expose `activationState` / `homeautomation`
  endpoints. If this add-on ever stops working permanently, there is
  currently no official replacement — only reads can migrate to V2.
- **MFA is unsupported.** By design.

## What this add-on does NOT do

- It does not touch your HA configuration automatically. Hook up
  `rest_command` / `rest:` sensors yourself.
- It does not call the public `monitoringapi.solaredge.com` API.
- It does not store credentials outside the HA add-on options store.
- It does not log credentials, Cognito tokens, or cookie values.

## Credits

The Cognito SRP flow follows the pattern first published publicly in the
[`WeeJeWel/com.solaredge` PR #2](https://github.com/WeeJeWel/com.solaredge/pull/2)
by `jbothe`. The token-exchange URL and `SE_WEB_CLIENT_ID` are
independently corroborated by the `domoticz` project's
[`SolarEdgeAPI.cpp`](https://github.com/domoticz/domoticz/blob/master/hardware/SolarEdgeAPI.cpp).
