# Security

What the application does to protect financial and personal data, how that is checked, and what is still open.

## Controls

| Area | Control |
|---|---|
| Passwords | argon2id. Policy: 10+ characters with upper, lower and a digit. Temporary passwords set by an administrator must be changed at first sign-in; changing a password signs out the account's other sessions. |
| Sign-in | Five wrong passwords lock the account for 15 minutes. Unknown user, wrong password and locked account return the same message. Inputs are type-checked (no operator objects). |
| Sessions | Random 256-bit token in an httpOnly, SameSite=Strict cookie (Secure in production). Only the SHA-256 is stored, so a database leak cannot be replayed. Sessions end after a fixed lifetime (`SESSION_TTL_HOURS`, default 12) or after `SESSION_IDLE_MINUTES` without use (default 60), are revoked on logout, deactivation, password reset and role or branch change, and can be listed and revoked by the user or an administrator. |
| Authorization | `module:action` permissions per role, checked in the API on every route. A test reads the live route table and fails if a route is added without authentication, a password-change guard, a permission or branch resolution. |
| Branch isolation | `X-Branch-Id` is validated against the user's assigned branches on every branch-scoped route. Another branch's record is reported as not found, never as forbidden. |
| Separation of duties | Only a Super Admin can create, change, reset or deactivate administrators. Nobody can change their own role. The last active Super Admin cannot be demoted or deactivated. |
| Financial integrity | Receipts, vouchers, voucher lines and the audit log are immutable at database level (triggers). Corrections are reversals with a reason. Vouchers must balance (deferred constraint). Forms carry idempotency keys against double posting. Money is integer paise. |
| Audit trail | Append-only. Records sign-ins, every create/update/reverse/export, reveals of ID and bank numbers (field, never value), user and settings changes (before and after). Readable only by Super Admin, Company Admin and Auditor; secrets are redacted again when displayed. |
| Sensitive fields | Aadhaar, PAN, ID and bank account numbers encrypted with AES-256-GCM; masked in every response and export; revealing needs a role and is audited and rate-limited. |
| Browser | Helmet headers (CSP, HSTS, nosniff, frame and referrer policy), `Cache-Control: no-store` on all API responses, CORS limited to the configured origins, state-changing requests from any other Origin refused. |
| Input | Every request body and query is validated with Zod; SQL is always parameterised; sort keys are whitelisted; NUL characters and absurd nesting are refused; bodies over 256 KB are refused; CSV and Excel exports neutralise formula injection. |
| Errors | Failures return a short message. No stack traces, SQL or paths leave the server (checked on every response of the sweep). |
| Uploads | Only PDF, PNG and JPEG, up to 5 MB. The type is decided from the file's own first bytes and must agree with the type it was sent as; the browser's claim and the file name are never trusted (a name is stripped of path characters and kept only as a label). Files sit in the database, not on disk, so there is no path to traverse and the ordinary backup covers them. Downloads are always attachments with `nosniff` and a sandboxing CSP, so a file can never run in the application's origin. Identity documents open only for the roles that may reveal an ID number. Uploads, downloads and voids are audited. Documents and letters cannot be edited or deleted, even by a database user (triggers); a wrong document is voided with a reason. |
| Closed years | Once a financial year is closed for a branch, no voucher or customer receipt dated inside it can be posted or reversed. The rule is a database trigger, with a clear message from the API on top. A closing record can only be reopened once, with a reason, by a role that holds delete permission on accounting; it can never be edited or deleted. Opening-balance and closing vouchers cannot be reversed through the ordinary voucher route. |
| Auto-posted entries | Loan disbursement vouchers are created in the same transaction as the account's activation, at most one per account (a unique index), and cannot be reversed through the voucher route. Customer-receipt vouchers are split into principal and interest in the same transaction as the receipt and are reversed with it. Both respect the closed-year lock. |
| Two-step sign-in | Optional time-based codes (RFC 6238, any authenticator app). The secret is encrypted at rest; ten single-use backup codes are shown once and stored only as hashes. After the password the person holds a five-minute, single-purpose challenge (stored hashed) and no session; five wrong codes kill the challenge and each one counts toward the account lockout, which is not cleared until the second step succeeds. A code works once (replay is refused atomically), turning it on signs out every other device, and turning it off or re-issuing codes needs the password and a current code. An administrator can reset it for someone who has lost their phone, which ends their sessions and forces a new password. Enrolment, use of a backup code, failures, reset and disabling are all audited. |
| Rate limiting | One ceiling per client address across the API (`RATE_LIMIT_PER_MINUTE`), tighter limits on sign-in and reveals. |
| Configuration | In production the server refuses to start without an encryption key, or with an http web origin. |

## How it is checked

- `npm test`: 102 unit tests (permissions, route-table rules, encryption, input rules, money, reports, admin rules).
- `npm run test:integration` (`tests/run_all.sh`): fifteen API suites and twelve browser suites, each against a fresh database.
- `tests/api/security.sh` (see tests/api/security.sh) is the sweep: every route is called without a session (must be 401); every route is called as each of the seven roles and the result compared with the permission table (must be 403 exactly when the role lacks the permission); every list route is hit with injection, NUL, oversized, malformed and nested input and every write route with hostile bodies (never a 5xx, no rows changed); hostile ids, branch headers and cookies; cross-site requests; cookie flags; token reuse after logout, expiry and password change; lockout; rate limiting and production start-up rules on separate server instances.

Found and fixed during Phase 12: a NUL character in any search box caused a 500 on every list screen, and an impossible date in the receipts register did the same. Malformed JSON bodies also returned 500 and now return 400.

## Known limits (accepted or not yet built)

- **Two-step verification is optional.** Each person can turn it on from Account settings; it is not yet possible to require it for a role. Run behind HTTPS and restrict network access where possible.
- **Lockout is per account, not per address.** The general rate limit applies per address.
- **Dependency advisories.** `npm audit --omit=dev` (what runs in production) reports one: `uuid` under `exceljs`, which affects only calls that pass a buffer; exceljs does not make such calls. The zod advisory (memory use on oversized collections) was cleared by moving to zod 4, with `@hookform/resolvers` 5. The remaining findings (`vitest`, `tinypool`, `esbuild`) are in the test runner and dev server only and never ship. Request bodies are capped at 256 KB and every array in a schema has a maximum.
- **Backups are outside the application** (`scripts/backup.sh`, `scripts/restore.sh`). Schedule them, copy them off the machine and practise a restore. Losing `FIELD_ENCRYPTION_KEY` makes stored ID and bank numbers unreadable even with a good backup: store the key separately and back it up.

## Before going live

1. Serve the web app and API over HTTPS only; set `NODE_ENV=production`, `WEB_ORIGIN` (https), a fresh `FIELD_ENCRYPTION_KEY` (`openssl rand -base64 32`).
2. Seed the first administrator with a long unique password, sign in, change it, then remove `SEED_ADMIN_PASSWORD` from the environment.
3. Create a named account per person; give each the lowest role that does the job. Deactivate, do not share, accounts.
4. Schedule `scripts/backup.sh` daily, keep copies elsewhere, and test `scripts/restore.sh` into an empty database.
5. Review the audit log weekly (Administration, Audit Log), watching reveals, exports, reversals and user changes.
6. Run `npm audit` and the integration suites after every dependency update.
