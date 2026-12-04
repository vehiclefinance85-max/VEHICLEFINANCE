// Prints the authenticator code for a base32 secret: node tests/totp.mjs <secret> [stepOffset]. Independent of the app's own implementation.
import { createHmac } from "node:crypto";
const [secret, off = "0"] = process.argv.slice(2);
const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let bits = 0, val = 0; const bytes = [];
for (const c of secret) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; } }
const counter = Math.floor(Date.now() / 30000) + Number(off);
const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
const h = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
const o = h[19] & 15;
console.log(String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0"));
