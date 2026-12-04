// Shared tiny utilities. Kept dependency-free and side-effect-free so they
// are safe to import from both the HTTP server and the test harness.

/**
 * Parse an environment-variable-style string into a strict boolean.
 *
 * Returns `defaultValue` for undefined / null / empty string / unrecognised
 * input. This is deliberate: the caller sets `defaultValue = true` for
 * safety-critical flags like SAFE_MODE so a typo in the add-on options does
 * not disable write-protection.
 *
 * Accepted truthy:  "true"  "1"  "yes"  "on"   (case-insensitive, trimmed)
 * Accepted falsy:   "false" "0"  "no"   "off"
 */
export function parseBool(value, defaultValue) {
  if (value === undefined || value === null) return defaultValue;
  const v = String(value).toLowerCase().trim();
  if (v === "") return defaultValue;
  if (["true", "1", "yes", "on"].includes(v)) return true;
  if (["false", "0", "no", "off"].includes(v)) return false;
  return defaultValue;
}
