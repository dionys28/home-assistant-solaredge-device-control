// List every device on the site with its reporterId, serial number, model,
// and current activation mode. Use this to confirm the boiler's reporterId
// BEFORE you set SOLAREDGE_DEVICE_ID.
//
//   npm run inspect-devices

import { SolarEdgeClient } from "../src/solaredge.js";

const { SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD, SOLAREDGE_SITE_ID } = process.env;

if (!SOLAREDGE_USERNAME || !SOLAREDGE_PASSWORD || !SOLAREDGE_SITE_ID) {
  console.error(
    "Missing SOLAREDGE_USERNAME / SOLAREDGE_PASSWORD / SOLAREDGE_SITE_ID."
  );
  process.exit(1);
}

const client = new SolarEdgeClient();
await client.login(SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD);

const envelope = await client.listSiteDevices(SOLAREDGE_SITE_ID);
const devices =
  envelope?.data?.devices ?? envelope?.data?.data?.devices ?? [];

if (!devices.length) {
  console.log("No devices found. Is the site id correct?");
  process.exit(0);
}

console.log(`\nSite ${SOLAREDGE_SITE_ID}: ${devices.length} device(s)\n`);
for (const d of devices) {
  console.log(`  name:          ${d.name ?? "(none)"}`);
  console.log(`  reporterId:    ${d.reporterId}`);
  console.log(`  serialNumber:  ${d.serialNumber}`);
  console.log(`  model:         ${d.manufacturer ?? ""} ${d.model ?? ""}`.trim());
  console.log(`  mode:          ${d.activationMode ?? "?"}`);
  console.log(`  online:        ${d.communicationStatus === "ACTIVE"}`);
  console.log(`  ratedPower:    ${d.config?.ratedPower ?? "n/a"} W`);
  console.log("");
}

console.log(
  "Pick the reporterId for the boiler and set SOLAREDGE_DEVICE_ID in .env / add-on config."
);
