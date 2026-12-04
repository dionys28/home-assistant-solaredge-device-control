// Unit tests for parseBool. Covers in particular the SAFE_MODE edge cases:
// "false" must produce false, and anything ambiguous must keep the caller's
// secure default (true).

import assert from "node:assert/strict";
import { parseBool } from "../src/util.js";

const SAFE_DEFAULT = true;

const cases = [
  // name                               input           default         expected
  ["string 'true'",                     "true",         SAFE_DEFAULT,   true],
  ["string 'false' (the bug case)",     "false",        SAFE_DEFAULT,   false],
  ["string '0'",                        "0",            SAFE_DEFAULT,   false],
  ["string '1'",                        "1",            SAFE_DEFAULT,   true],
  ["string 'yes'",                      "yes",          SAFE_DEFAULT,   true],
  ["string 'no'",                       "no",           SAFE_DEFAULT,   false],
  ["string 'on'",                       "on",           SAFE_DEFAULT,   true],
  ["string 'off'",                      "off",          SAFE_DEFAULT,   false],
  ["mixed case 'TRUE'",                 "TRUE",         SAFE_DEFAULT,   true],
  ["mixed case 'False'",                "False",        SAFE_DEFAULT,   false],
  ["whitespace '  true  '",             "  true  ",     SAFE_DEFAULT,   true],
  ["whitespace '\\tfalse\\n'",          "\tfalse\n",    SAFE_DEFAULT,   false],
  ["empty string → secure default",     "",             SAFE_DEFAULT,   SAFE_DEFAULT],
  ["undefined → secure default",        undefined,      SAFE_DEFAULT,   SAFE_DEFAULT],
  ["null → secure default",             null,           SAFE_DEFAULT,   SAFE_DEFAULT],
  ["garbage 'maybe' → secure default",  "maybe",        SAFE_DEFAULT,   SAFE_DEFAULT],
  ["garbage 'null' string → secure",    "null",         SAFE_DEFAULT,   SAFE_DEFAULT],
  ["default=false honored on undefined", undefined,     false,          false],
  ["default=false honored on garbage",  "xyz",          false,          false],
];

let failed = 0;
for (const [name, input, def, expected] of cases) {
  const actual = parseBool(input, def);
  try {
    assert.equal(actual, expected);
    console.log(`  ok   ${name}`);
  } catch {
    failed++;
    console.error(
      `  FAIL ${name}: input=${JSON.stringify(input)} default=${def} ` +
        `expected=${expected} actual=${actual}`
    );
  }
}

if (failed) {
  console.error(`\n${failed} test(s) failed.`);
  process.exit(1);
}
console.log(`\nparse-bool: ${cases.length} passed.`);
