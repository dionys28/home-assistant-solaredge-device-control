// CLI helper for setting a device's activation state. Intended for local
// testing only — the HA add-on uses the HTTP server, not this script.
//
//   npm run set-state -- AUTO
//   npm run set-state -- SCHEDULE
//   npm run set-state -- OFF
//   npm run set-state -- ON
//   npm run set-state -- ON 3600
//   npm run set-state -- MANUAL 50
//   npm run set-state -- MANUAL 50 1800
//
// To prevent accidents, this script refuses to run unless SAFE_MODE=false
// is explicitly set in the environment.

import { SolarEdgeClient } from "../src/solaredge.js";

const {
  SOLAREDGE_USERNAME,
  SOLAREDGE_PASSWORD,
  SOLAREDGE_SITE_ID,
  SOLAREDGE_DEVICE_ID,
  SAFE_MODE,
} = process.env;

for (const [k, v] of Object.entries({
  SOLAREDGE_USERNAME,
  SOLAREDGE_PASSWORD,
  SOLAREDGE_SITE_ID,
  SOLAREDGE_DEVICE_ID,
})) {
  if (!v) {
    console.error(`Missing ${k} in .env.`);
    process.exit(1);
  }
}

const safeOn = !(SAFE_MODE && String(SAFE_MODE).toLowerCase() === "false");
if (safeOn) {
  console.error(
    "Refusing to send a write command while SAFE_MODE is enabled. " +
      "Set SAFE_MODE=false in .env to acknowledge."
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const kind = (args[0] || "").toUpperCase();

let body;
switch (kind) {
  case "AUTO":
    body = { mode: "AUTO", level: null, duration: null };
    break;
  case "SCHEDULE":
    body = { mode: "SCHEDULE", level: null, duration: null };
    break;
  case "OFF":
    body = { mode: "MANUAL", level: 0, duration: null };
    break;
  case "ON":
    body = {
      mode: "MANUAL",
      level: 100,
      duration: parseNullableInt(args[1]),
    };
    break;
  case "MANUAL": {
    const level = Number(args[1]);
    if (!Number.isFinite(level) || level < 0 || level > 100) {
      console.error("MANUAL requires a level 0..100 as the next argument.");
      process.exit(1);
    }
    body = {
      mode: "MANUAL",
      level,
      duration: parseNullableInt(args[2]),
    };
    break;
  }
  default:
    console.error(
      "Usage: AUTO | SCHEDULE | OFF | ON [duration] | MANUAL <level> [duration]"
    );
    process.exit(1);
}

const client = new SolarEdgeClient();
await client.login(SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD);
const result = await client.setDeviceActivationState(
  SOLAREDGE_SITE_ID,
  SOLAREDGE_DEVICE_ID,
  body
);
console.log(`sent ${JSON.stringify(body)} -> status=${result.status}`);

function parseNullableInt(raw) {
  if (raw === undefined || raw === null || raw === "null") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return n;
}
