// AWS Cognito USER_SRP_AUTH sign-in — self-contained, dependency-free.
//
// Why this exists: SolarEdge retired POST /solaredge-apigw/api/login in
// November 2026. The replacement path is AWS Cognito. The mobile/web app
// client accepts USER_SRP_AUTH, which proves knowledge of the password
// without ever transmitting it and does not require a browser flow.
//
// The two public constants below (user pool + client id) are extracted from
// SolarEdge's own clients. They are the SAME across all SolarEdge accounts
// in the EU region — nothing user-specific here. If SolarEdge rotates them,
// the add-on will fail at InitiateAuth with a clear error.
//
// Downstream: this module returns the raw Cognito AuthenticationResult
// (IdToken, AccessToken, RefreshToken, ExpiresIn, TokenType). It is the
// caller's job to trade those for monitoring.solaredge.com session cookies
// via POST /services/auth/token?legacy=false.
//
// Credits: the SRP arithmetic follows the pattern used by WeeJeWel PR #2
// (jbothe) and the AWS Cognito SRP spec (RFC 5054 variant with HKDF).

import crypto from "node:crypto";

const REGION = "eu-central-1";
const USER_POOL_ID = "eu-central-1_fVUTz39em";
const CLIENT_ID = "ugfnsujd3384sshcjehaphlh3";

// RFC 3526 group 15 (3072-bit prime) — the modulus Cognito uses for SRP.
const N_HEX = [
  "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD",
  "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED",
  "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F",
  "83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B",
  "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510",
  "15728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7",
  "ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200C",
  "BBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF",
].join("");
const N = BigInt(`0x${N_HEX}`);
const G = 2n;

const sha256 = (...buffers) =>
  crypto.createHash("sha256").update(Buffer.concat(buffers)).digest();

// Cognito's SRP pads positive BigInts with a leading zero byte if the top bit
// is set, so the value round-trips through a signed hash input as "positive".
function bnToBytes(value) {
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  if (/^[89a-f]/i.test(hex)) hex = `00${hex}`;
  return Buffer.from(hex, "hex");
}

const bytesToBn = (buffer) =>
  BigInt(`0x${buffer.toString("hex") || "0"}`);

function modPow(base, exponent, modulus) {
  let result = 1n;
  base %= modulus;
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
    exponent >>= 1n;
  }
  return result;
}

const K = bytesToBn(sha256(bnToBytes(N), bnToBytes(G)));

// Cognito's exact timestamp format: "Thu Oct 22 13:11:30 UTC 2026"
// (weekday abbrev, month abbrev, day-of-month NOT zero-padded).
function cognitoTimestamp(date = new Date()) {
  const [weekday, day, month, year] = date
    .toUTCString()
    .replace(",", "")
    .split(" ");
  const time = date.toISOString().slice(11, 19);
  return `${weekday} ${month} ${Number(day)} ${time} UTC ${year}`;
}

async function cognitoCall(target, body) {
  const res = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-amz-json-1.1",
      "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new CognitoError(
      json.message ?? res.statusText ?? "Cognito call failed",
      { type: json.__type, status: res.status }
    );
    throw err;
  }
  return json;
}

export class CognitoError extends Error {
  constructor(message, { type, status } = {}) {
    super(message);
    this.name = "CognitoError";
    this.type = type ?? null;
    this.status = status ?? null;
  }
}

export class CognitoMfaRequiredError extends CognitoError {
  constructor(challengeName) {
    super(
      `Cognito requires an additional ${challengeName} challenge — this add-on ` +
        `does not support 2FA/MFA. Disable MFA on the SolarEdge account or ` +
        `use a dedicated non-MFA sub-user.`,
      { type: "MFA_REQUIRED" }
    );
    this.name = "CognitoMfaRequiredError";
    this.challengeName = challengeName;
  }
}

/**
 * Sign in to SolarEdge's Cognito user pool via USER_SRP_AUTH.
 *
 * Returns { IdToken, AccessToken, RefreshToken, ExpiresIn, TokenType }.
 * Throws CognitoMfaRequiredError if the account has MFA enabled.
 * Throws CognitoError with type="NotAuthorizedException" on bad credentials.
 */
export async function cognitoSignIn({ username, password }) {
  if (!username || !password) {
    throw new CognitoError("username and password are required");
  }

  // Client ephemeral a in [1, N-1]; A = g^a mod N.
  const a = bytesToBn(crypto.randomBytes(128));
  const A = modPow(G, a, N);

  const challenge = await cognitoCall("InitiateAuth", {
    ClientId: CLIENT_ID,
    AuthFlow: "USER_SRP_AUTH",
    AuthParameters: {
      USERNAME: username,
      SRP_A: A.toString(16),
    },
  });

  if (challenge.ChallengeName !== "PASSWORD_VERIFIER") {
    throw new CognitoError(
      `Unexpected initial challenge: ${challenge.ChallengeName}`
    );
  }

  const {
    SALT: salt,
    SECRET_BLOCK: secretBlock,
    SRP_B: srpB,
    USER_ID_FOR_SRP: userId,
  } = challenge.ChallengeParameters;

  const B = BigInt(`0x${srpB}`);
  if (B % N === 0n) {
    throw new CognitoError("Invalid SRP server value (B mod N == 0)");
  }

  // The pool "name" is everything after the underscore in the pool id.
  const poolName = USER_POOL_ID.split("_")[1];

  // u = H(A | B)
  const u = bytesToBn(sha256(bnToBytes(A), bnToBytes(B)));
  // x = H(salt | H(poolName | userId : password))
  const x = bytesToBn(
    sha256(
      bnToBytes(BigInt(`0x${salt}`)),
      sha256(Buffer.from(`${poolName}${userId}:${password}`))
    )
  );

  // S = (B - k * g^x) ^ (a + u*x) mod N
  const gx = modPow(G, x, N);
  const S = modPow(
    (((B - K * gx) % N) + N) % N,
    a + u * x,
    N
  );

  // HKDF-SHA256 (single-block) with info "Caldera Derived Key\x01".
  const prk = crypto
    .createHmac("sha256", bnToBytes(u))
    .update(bnToBytes(S))
    .digest();
  const key = crypto
    .createHmac("sha256", prk)
    .update(
      Buffer.concat([Buffer.from("Caldera Derived Key"), Buffer.from([1])])
    )
    .digest()
    .subarray(0, 16);

  const timestamp = cognitoTimestamp();
  const signature = crypto
    .createHmac("sha256", key)
    .update(
      Buffer.concat([
        Buffer.from(poolName),
        Buffer.from(userId),
        Buffer.from(secretBlock, "base64"),
        Buffer.from(timestamp),
      ])
    )
    .digest("base64");

  const result = await cognitoCall("RespondToAuthChallenge", {
    ClientId: CLIENT_ID,
    ChallengeName: "PASSWORD_VERIFIER",
    ChallengeResponses: {
      USERNAME: userId,
      PASSWORD_CLAIM_SECRET_BLOCK: secretBlock,
      TIMESTAMP: timestamp,
      PASSWORD_CLAIM_SIGNATURE: signature,
    },
  });

  if (!result.AuthenticationResult) {
    if (result.ChallengeName) {
      throw new CognitoMfaRequiredError(result.ChallengeName);
    }
    throw new CognitoError("Cognito returned no AuthenticationResult");
  }

  return result.AuthenticationResult;
}

// Exported for tests / diagnostics only.
export const __internals = {
  REGION,
  USER_POOL_ID,
  CLIENT_ID,
  cognitoTimestamp,
  bnToBytes,
  bytesToBn,
  modPow,
};
