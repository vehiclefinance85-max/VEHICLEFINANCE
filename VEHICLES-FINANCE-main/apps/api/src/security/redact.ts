/** Keys whose values must never reach a screen or a file, whatever an earlier phase stored. */
const SECRET_KEY = /password|hash|token|secret|_enc$|^aadhaar$|^pan$/i;
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? "[hidden]" : redact(v)]));
  return value;
}

