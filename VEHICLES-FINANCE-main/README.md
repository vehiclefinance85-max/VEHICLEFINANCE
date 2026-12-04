# Vehicle Finance ERP

Monorepo: `apps/web` (React + Vite + Tailwind), `apps/api` (Express + PostgreSQL), `packages/shared` (Zod schemas, roles and permissions).

## Run locally

1. Create a PostgreSQL database, e.g. `vehicle_finance`.
2. `cp apps/api/.env.example apps/api/.env` and set `DATABASE_URL`, `SEED_ADMIN_PASSWORD` and `FIELD_ENCRYPTION_KEY` (generate with `openssl rand -base64 32`). The API will not start without a valid key. **Back the key up separately from the database: without it, stored Aadhaar/PAN numbers cannot be read.**
3. Install and prepare:

```
npm install
npm run build -w @vfe/shared
npm run migrate
npm run seed
```

4. Start both servers in two terminals:

```
npm run dev:api     # http://localhost:4000
npm run dev:web     # http://localhost:5173
```

Sign in as the seeded admin. A password change is forced at first login.

## Deploying the web app to Vercel

Set the Vercel project's Root Directory to the repository root (`.`), not `apps/web`, so Vercel installs from the root npm workspace and lockfile. The root `vercel.json` builds `@vfe/shared` before `@vfe/web`; the frontend build still runs TypeScript checks. Vercel serves the resulting `apps/web/dist` directory.

## Checks

```
npm run typecheck
npm test                  # unit tests
npm run build
npm run test:integration  # every API and browser suite on a throwaway database (see tests/run_all.sh)
```

The integration suites need PostgreSQL 16 binaries and, for the browser suites, Playwright. `tests/run_all.sh api` or `ui` runs one half. See `SECURITY.md` for what the security suite covers.

## Status

| Phase | State |
|---|---|
| 1. Architecture and design system | Done |
| 2. Authentication and RBAC | Done |
| 3. Dashboard and navigation | Done: navigation shell; Dashboard from live data with a date range (Today, This week, This month, This financial year, Last 30 days, Custom): outstanding, collected, overdue, disbursed, new customers, collections chart (daily, or monthly for long ranges), largest overdue accounts, installments due soon, latest receipts, and alerts (insurance, recovery, accounts awaiting activation). Each block appears only if the role may view that module. **Not built:** branch-wise comparison and a collection-versus-outstanding chart (the dashboard shows one branch at a time) |
| 4. Master Management | Done: lines, book numbers, groups, dealers, branches, messages, narrations |
| 5. Customer Management | Done: customers, guarantors, masked KYC, audited reveal, duplicate detection, CSV export. Document upload is not built yet. Finance history on the profile arrives with Phase 7 |
| 6. Vehicle Management | Done: vehicles, insurance-expiry tracking and alerts, customer and dealer links, CSV export. Finance history and seizure status on the vehicle arrive with Phase 7 |
| 7. Finance Management | Done: finance accounts, installment schedule generator (flat and reducing balance; monthly, fortnightly, weekly), live preview, activation and status workflow, encrypted bank account with audited reveal, finance history on customer and vehicle profiles, CSV export. |
| 7b. Vehicle Seizing | Done: recovery cases from notice to settlement (notice, recovery pending, seized, in yard, released, auctioned, settled); seizing or releasing moves the finance account's status; append-only case history; shown on account and vehicle profiles |
| 8. Transactions and Collections | Done: receipt entry (cash, cheque, UPI, bank transfer, ECS/NACH; part, advance and arrears payments in one screen), receipts register with filters and CSV, printable receipt, reversal with a reason, duplicate protection; Collections: today/due/overdue list, Demand and Collection, Agent Performance. **Not in this phase:** Payment/Receipt Voucher, Journal and Contra entries (need the Account Master, Phase 9); Document Upload and Letters were added later, see Phase 8b |
| 8b. Documents and Letters | Done: PDF/PNG/JPEG documents (5 MB, type checked from the file's own bytes) attached to customers, vehicles, finance accounts and recovery cases, stored in the database so backups cover them, downloaded only as attachments, voided with a reason and never deleted; identity documents open only for the roles that may reveal an ID number; Letters: demand notice, notice of repossession and No Objection Certificate generated as PDFs from an immutable snapshot, numbered LTR-nnnnnn, with a register |
| 9. Accounting and Ledger | Done: Account Master (chart of accounts), Payment / Receipt / Journal / Contra vouchers, every customer receipt posted to the books automatically, General Ledger, Cash Book, Bank Book, Day Book, Trial Balance, Customer Ledger, Outstanding Balances, Account Closure, Voucher Register (filter by type for the Payment, Receipt and Journal registers). **Not in this phase:** opening-balance screen (enter openings with a Journal Entry), year-end closing, balance sheet and profit and loss, interest/principal split of receipts |
| 9b. Accounting extras | Done: Opening Balances (one voucher per branch, assets/liabilities/capital, entered at a 1 April, reversed with a reason), Profit and Loss and Balance Sheet (from posted entries, CSV export, branch scoped), Year-end Closing (moves the year's profit or loss to Retained Earnings and locks the year; a later year cannot be closed before an earlier one; reopening is administrator only, with a reason, and keeps both records). The lock is a database trigger, so no route can bypass it; customer receipts dated in a closed year are refused with a clear message |
| 9c. Auto-posting | Done: activating a finance account posts a Loan Disbursement voucher once (Dr Hire Purchase Receivable for the principal, Cr Bank for the finance paid out, charges to documentation income, hypothecation income and RTO payable; charges collected up front go to cash or bank, financed charges join the receivable). Each customer receipt now posts Dr Cash or Bank, Cr Hire Purchase Receivable (principal) and Cr Interest Income, with interest recognised in proportion to what is paid of each installment so part payments add up exactly. Disbursements cannot be reversed on their own; activating into a closed year is refused. Migration 014 brings existing accounts and receipts into line and refuses to run while a year is closed |
| 9d. Top bar | Done: global search (customers by name, number or mobile; vehicles by number, registration, engine or chassis; finance accounts; receipts; vouchers; recovery cases), limited to the selected branch and to what the role may view, with `/` and Ctrl+K to focus it. A notifications bell lists what needs attention from live data: overdue and due-today accounts, accounts waiting to be activated, open recovery cases, expired and soon-due vehicle insurance. Optional two-step sign-in with any authenticator app, backup codes, and an administrator reset (migration 015) |
| 10. Reports | Done: Reports: hub, 10 new reports, PDF / Excel / CSV export, print layouts |
| 11. Administration and Settings | Done: Administration (users, audit log, roles) and Settings (company profile, system, account) |
| 12. Testing and security | Done: Testing and security: route-by-route permission sweep, hostile-input and cross-site checks, production start-up rules, dependency fixes, integration suites in `tests/`, `SECURITY.md` |

## Vehicles

Registration, engine and chassis numbers are normalised (upper-case, no spaces or dashes) and unique company-wide, so one vehicle cannot be registered twice, even across branches. Insurance status is calculated on the India business date (Asia/Kolkata), not the server's UTC date: expired once the due date has passed, "due soon" from today up to 30 days ahead. Inactive vehicles are left out of the alert counts. A customer or dealer that has vehicles cannot be deleted; mark it inactive instead.

Assumption to confirm against the PROFIT+ screens: "Vehicle Type" is modelled as Transport / Non-transport, and "Vehicle Category" as two-wheeler, three-wheeler, car, LCV, HCV, tractor, other.

## Finance

All money is stored and calculated as integer paise, never floating-point rupees. The schedule engine lives in `packages/shared/src/finance.ts` and is used by both the browser preview and the server; the server recalculates every schedule from the submitted terms and never trusts client totals.

- **Interest methods:** *Flat*: interest = principal × rate × term, on the original amount, with equal installments. *Reducing balance*: interest each period on the balance owed, with level EMI. Rounding is to the paisa and the last installment absorbs the difference. The preview shows the calculation and the reducing-balance rate a flat quote is equivalent to.
- **Lifecycle:** an account is created *Pending* (editable, deletable by admins), then *Activated*. After activation the database itself rejects changes to amounts, rate, dates and the schedule (triggers), and activation verifies that the schedule adds up to the stated totals. Later moves: Active → Defaulted / Seized / Closed; Defaulted or Seized → Active (reinstate) or Closed. Defaulted, Seized and reinstate need a written reason; Closed is final and needs every installment paid. Every move is kept in an append-only status history and the audit log.
- **Overdue** is derived on read (an active account with an unpaid installment past its due date, on the India business date), not stored.
- One open (not closed) account per vehicle. A financed vehicle's customer cannot be changed, and customers or vehicles with finance accounts cannot be deleted.
- Bank account numbers are encrypted like KYC numbers, shown masked, and every reveal is audited.

Assumptions to confirm against PROFIT+: down payment and initial payment are upfront receipts and are not netted from the schedule; documentation, RTO and HP charges are collected upfront unless "Add the charges to the financed amount" is ticked; activation has no maker-checker approval; the interest-method list can be toggled through the API but has no screen yet (Settings, Phase 11).

## Receipts and collections

- **Allocation:** a receipt is applied to the oldest unpaid installments first. A part payment leaves the rest owing; an amount larger than what is due runs into later installments and is shown as *advance*; an amount above the total outstanding is refused. The database keeps each installment's paid amount in step with the receipt allocations (triggers), so the two cannot drift.
- **Immutable receipts:** a receipt (`R000001`...) can never be edited or deleted, not even by an administrator or by SQL. A mistake is *reversed* with a written reason: the money comes off the installments, the receipt stays on record as Reversed, and its allocations are kept. A reversed cheque number can be entered again; a reversed receipt-book number stays used. Receipts on a closed account cannot be reversed.
- **Duplicate protection:** each entry form carries a one-time request key, so a double click or retry after a dropped connection returns the original receipt instead of posting twice (tested with four simultaneous requests); the same cheque/reference on an account, or the same receipt-book number, is refused; the same account, amount and mode within 10 minutes asks for confirmation.
- **Demand and Collection** for a period: demand = arrears brought forward + installments falling in the period; collected = posted receipts in the period applied to installments due by the period end; remaining = demand - collected; percentage = collected / demand. Money received for installments due after the period is reported as advance and is not counted in the percentage. Reversed receipts are excluded.
- **Agent Performance** is by who collected the money. Installments have no agent assignment, so there is no per-agent demand or target.
- The Collection Register and Collection History in the specification are the Receipts register (one list, not two copies).

Assumptions to confirm against PROFIT+: the receipt layout and wording, and whether receipts on a seized account should be allowed (they are).

## Accounting

- **Double entry:** every voucher is stored as debit and credit lines. The database refuses, at commit, any voucher whose debits and credits differ, and refuses lines added to a voucher after it was posted. Vouchers and lines cannot be edited or deleted, not even by SQL; a wrong voucher is *reversed* with a reason and drops out of every ledger and balance while staying on record.
- **Customer receipts post themselves:** Dr Cash in Hand (cash) or Bank Account (cheque, UPI, bank transfer, ECS/NACH) / Cr Hire Purchase Receivable, in the same transaction as the receipt, using the receipt number as the voucher number. Reversing a receipt reverses its entry. Receipts taken before accounting was added are brought into the books by the migration (checked identical to live posting). Hire Purchase Receivable is reserved for this and cannot be used by hand.
- **Rules on hand-entered vouchers:** a Payment or Receipt voucher has one cash or bank side and counter-accounts that are not cash or bank (moving money between them is a Contra entry); a Journal must balance and each line is a debit or a credit; no future dates; each form carries a one-time key so a double click cannot post twice.
- **Account Master:** three system accounts (Cash in Hand, Bank Account, Hire Purchase Receivable) can be renamed but not deleted, re-typed or made inactive; an account with entries cannot be deleted or re-typed. Accounts are shared by all branches; vouchers and every report are per branch.
- **Customer Ledger** is built from the finance schedule and receipts: each installment appears as a demand on its due date, each receipt as money received, with a running balance (positive = customer owes, negative = paid in advance). It is separate from the General Ledger, whose receivable account carries the receipts at account level.
- **Not built:** per-branch opening balances, financial-year closing and lock, balance sheet, profit and loss, and splitting receipts into principal and interest income.

## Reports

`/reports` lists all 16 reports from the specification. Six already have their own page (Due List, Demand and Collection, Customer Ledger, Account Closure, Day Book, Outstanding) and are linked from the hub; ten are served by one engine: Customer Details, Monthly Transactions, Interest Calculations, Vehicle Seizing Details, Receipt Book Checklist, HP Register, Branch-wise, Pay Book, Collection Details and Overdue.

- Each report is declared once on the server (`apps/api/src/modules/reports/definitions.ts`): columns, filters and a parameterised query. The screen, the exports and the print-out all read that declaration.
- Filters: period or as-on date, customer, finance account, status, mode, receipt book, age bucket; plus search and column sorting. The default period is the selected financial year.
- Export: `GET /api/reports/:slug?format=csv|xlsx|pdf` (needs `reports:export`, audited with the filters and row count). PDF is generated on the server in A4 landscape. Its standard font has no rupee sign, so amounts are plain numbers headed "Amounts in Rs.".
- Print uses the browser's print dialog on a plain Times New Roman layout containing every row, not just the current page.
- A report over 10,000 rows is refused with a message to narrow the filters, rather than exported incomplete.
- Branch-wise spans the branches the user can access; every other report works on the selected branch only.

Known limits: receipts are not split between interest and principal, so Interest Calculations shows contracted interest and what has fallen due, not interest recovered. Overdue as-on dates in the past use today's paid amounts.

## Administration and settings

- **Users** (`/administration/users`): create, edit (name, email, role, branches), reset password, unlock, deactivate and reactivate, and sign someone out everywhere. A change of role or branches signs the person out so the new access applies at once. Only a Super Admin can manage Super Admins and Company Admins, you cannot change your own role, and passwords are never stored in the audit log.
- **Audit Log** (`/administration/audit`): who did what and when, filtered by date, user, action and record type, with before/after values and CSV export (the export is itself audited). Visible to Super Admin, Company Admin and Auditor; an Auditor sees only their own branches. Secrets are redacted on the way out whatever was stored.
- **Roles and Permissions** (`/administration/roles`): a read-only view of what each role can do. Permissions live in code (`packages/shared/src/rbac.ts`) and are enforced by the server, so changing them is a deployment, not a form.
- **Settings** (`/settings`, administrators only): company profile, shown in the sidebar, on printed receipts and vouchers, and on report headings and exports, plus live system figures (database size, migrations, record counts).
- **Account settings** (`/account`): your profile and the browsers you are signed in on, each of which you can sign out.
- Pages of a module the role cannot view show a plain "no access" page rather than failing piecemeal.

### Backup and recovery

Backups are made outside the application with `scripts/backup.sh` (needs `DATABASE_URL`; optional `BACKUP_DIR`, `BACKUP_KEEP_DAYS`). It writes a compressed dump and proves it can be read back before reporting success. `scripts/restore.sh <dump> <empty-database-url>` restores into a new empty database, refuses to touch a database that already has tables, and prints record counts to compare. Triggers that keep receipts, vouchers and the audit log immutable are part of the dump and are verified to survive a restore. Run the backup at least daily, keep copies on another machine, and practise a restore.

## Master data

Master lists are defined once in `packages/shared/src/master.ts` (fields, validation, search keys). The API router and the web forms and tables are both generated from those specs, so adding a simple master list means adding one spec and one migration. Branch-scoped lists (book numbers) are isolated per branch on the server.

## Security notes

The full list of controls, how they are tested and what remains open is in `SECURITY.md`. In brief:

- Passwords: argon2id. Sessions: random token in an httpOnly, SameSite=Strict cookie; only the SHA-256 is stored.
- Five failed logins lock the account for 15 minutes. Failure messages are identical for unknown user, wrong password and locked account.
- `audit_logs` is append-only, enforced by database triggers (UPDATE, DELETE and TRUNCATE are rejected).
- Permissions are enforced in the API (`requirePermission`). The web app only uses them to hide navigation.
- Aadhaar, PAN and other ID numbers are encrypted with AES-256-GCM. Only the last four characters and a keyed hash (for exact-match search and duplicate detection) are stored in clear. They are masked in every response and CSV export. Branch managers, finance officers and admins can reveal a full number; each reveal is rate-limited and written to the audit log (the field, never the value). Audit snapshots hold masked values only.
- A customer's identity numbers are unique company-wide. A duplicate attempt says one exists, without saying who or where.
- `resolveBranch` middleware validates the `X-Branch-Id` header against the user's assigned branches. It must be mounted on every branch-scoped route as modules are added.
