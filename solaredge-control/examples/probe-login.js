// Dump raw details of the Cognito -> SolarEdge token-exchange response so we
// can see what SolarEdge is actually returning after the 2026-11 login change.
//
// No credentials are printed. Token values are redacted to a length hint.
// Response body is printed in full IF it doesn't look like it contains a
// JWT; otherwise JWTs are shown as "<jwt len=NNN>".

import { cognitoSignIn } from "../src/cognito-srp.js";

const { SOLAREDGE_USERNAME, SOLAREDGE_PASSWORD } = process.env;
if (!SOLAREDGE_USERNAME || !SOLAREDGE_PASSWORD) {
  console.error("Missing SOLAREDGE_USERNAME / SOLAREDGE_PASSWORD in .env.");
  process.exit(1);
}

console.log("1) Cognito SRP sign-in...");
const tokens = await cognitoSignIn({
  username: SOLAREDGE_USERNAME,
  password: SOLAREDGE_PASSWORD,
});
console.log(
  `   got tokens: IdToken(len=${tokens.IdToken?.length ?? 0}), ` +
    `AccessToken(len=${tokens.AccessToken?.length ?? 0}), ` +
    `RefreshToken(len=${tokens.RefreshToken?.length ?? 0}), ` +
    `ExpiresIn=${tokens.ExpiresIn}, TokenType=${tokens.TokenType}`
);

async function probe(label, extraHeaders) {
  console.log(`\n2) Token exchange [${label}] ...`);
  const res = await fetch(
    "https://monitoring.solaredge.com/services/auth/token?legacy=false",
    {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/plain, */*",
        ...extraHeaders,
      },
      body: JSON.stringify({
        id_token: tokens.IdToken,
        access_token: tokens.AccessToken,
        refresh_token: tokens.RefreshToken,
        expires_in: tokens.ExpiresIn,
        token_type: tokens.TokenType,
      }),
    }
  );

  console.log(`   status: ${res.status} ${res.statusText}`);

  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [];
  console.log(`   Set-Cookie count: ${setCookies.length}`);
  for (const c of setCookies) {
    const [pair] = c.split(";");
    const name = pair.split("=")[0];
    const flags = c.split(";").slice(1).map((s) => s.trim());
    console.log(`     - ${name}  flags=[${flags.join(", ")}]`);
  }

  const headerDump = {};
  for (const [k, v] of res.headers.entries()) {
    if (k.toLowerCase() === "set-cookie") continue;
    headerDump[k] = v;
  }
  console.log("   response headers:", JSON.stringify(headerDump, null, 2));

  const text = await res.text();
  const redacted = text
    .replace(/eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/g,
      (m) => `<jwt len=${m.length}>`)
    .slice(0, 2000);
  console.log(`   body (${text.length} bytes, redacted):\n`, redacted);
}

await probe("minimal", {});

await probe("browser-ish", {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  Origin: "https://monitoring.solaredge.com",
  Referer: "https://monitoring.solaredge.com/",
});
