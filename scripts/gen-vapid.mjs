// Generates a VAPID key pair for Web Push.
//   npm run vapid
// Then store them as Worker secrets:
//   npx wrangler secret put VAPID_PUBLIC_KEY
//   npx wrangler secret put VAPID_PRIVATE_KEY
import { webcrypto as crypto } from "node:crypto";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const pub = await crypto.subtle.exportKey("raw", kp.publicKey);
const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);

console.log("VAPID_PUBLIC_KEY =", b64url(pub));
console.log("VAPID_PRIVATE_KEY =", jwk.d);
