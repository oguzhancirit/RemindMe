import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { encryptPayload, vapidAuthHeader, b64urlDecode, b64urlEncode } from "../src/webpush.js";

const ece = createRequire(import.meta.url)("http_ece");

test("aes128gcm payload decrypts with the reference http_ece implementation", async () => {
  // Fake browser (user agent) keys
  const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
  const uaJwk = await crypto.subtle.exportKey("jwk", ua.privateKey);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: "https://push.example.com/x", keys: { p256dh: b64urlEncode(uaPub), auth: b64urlEncode(auth) } };

  const message = JSON.stringify({ title: "RemindMe", body: "Drink water 💧" });
  const body = await encryptPayload(sub, message);

  const { createECDH } = await import("node:crypto");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(b64urlDecode(uaJwk.d)));
  const plain = ece.decrypt(Buffer.from(body), {
    version: "aes128gcm",
    privateKey: ecdh,
    dh: undefined,
    authSecret: Buffer.from(auth),
  });
  assert.equal(plain.toString("utf8"), message);
});

test("VAPID JWT verifies with the public key", async () => {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = b64urlEncode(await crypto.subtle.exportKey("raw", kp.publicKey));
  const privateKey = (await crypto.subtle.exportKey("jwk", kp.privateKey)).d;
  const h = await vapidAuthHeader("https://fcm.googleapis.com/fcm/send/abc", { publicKey, privateKey, subject: "mailto:a@b.c" });
  const m = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m);
  assert.equal(m[4], publicKey);
  const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(m[2])));
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, kp.publicKey, b64urlDecode(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`));
  assert.equal(ok, true);
});
