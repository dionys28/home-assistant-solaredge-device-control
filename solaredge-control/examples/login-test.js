// Verify end-to-end login WITHOUT touching any device.
//
//   npm run login-test
//
// On success it prints the cookie names set by SolarEdge. On failure it
// prints the error class and a human-readable message. No secrets are
// printed under any code path.

import { SolarEdgeClient } from "../src/solaredge.js";

const { SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD } = process.env;

if (!SOLAREDGE_USERNAME || !SOLAREDGE_PASSWORD) {
  console.error("Missing SOLAREDGE_USERNAME / SOLAREDGE_PASSWORD in .env.");
  process.exit(1);
}

const client = new SolarEdgeClient();

try {
  const info = await client.login(SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD);
  console.log("OK: login succeeded.");
  console.log(`cookies set: [${info.cookies.join(", ")}]`);
  console.log(`CSRF-TOKEN present: ${info.cookies.includes("CSRF-TOKEN")}`);
  process.exit(0);
} catch (err) {
  console.error(`FAIL: ${err.name}: ${err.message}`);
  if (err.status) console.error(`upstream status: ${err.status}`);
  process.exit(2);
}
