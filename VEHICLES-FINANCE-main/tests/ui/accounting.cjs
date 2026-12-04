const { chromium } = require("playwright");
const S = process.env.VFE_TMP || "/tmp/vfe-tests"; require("fs").mkdirSync(S, { recursive: true });
const BASE = "http://localhost:5173";
const results = [];
const step = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : " :: " + extra}`); };
const istDate = (days) => new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.includes("ERR_TUNNEL_CONNECTION_FAILED") || t.includes("status of 401") || t.includes("status of 409") || t.includes("status of 400")) return;
    problems.push("console: " + t);
  });
  let actual = 0;
  const some = async (sel, timeout = 4000) => { const end = Date.now() + timeout; while (Date.now() < end) { if ((await page.locator(sel).count()) >= 1) return true; await page.waitForTimeout(100); } return false; };
  const has = async (sel, n = 1, timeout = 4000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { actual = await page.locator(sel).count(); if (actual === n) return true; await page.waitForTimeout(100); }
    return false;
  };

  // sign in + forced password change
  await page.goto(BASE + "/login");
  await page.fill('input[name="username"]', "admin");
  await page.fill('input[name="password"]', "ChangeMe#12345");
  await page.click('button:has-text("Sign in")');
  await page.waitForURL("**/account/password");
  await page.fill('input[name="currentPassword"]', "ChangeMe#12345");
  await page.fill('input[name="newPassword"]', "BrandNew#2026w");
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026w");
  await page.click('button:has-text("Update password")');
  await page.waitForURL("**/dashboard");

  // seed a customer and a dealer through the API (same session cookie)
  const me = await (await context.request.get(BASE + "/api/auth/me")).json();
  const branch = me.user.branches[0].id;
  const H = { "X-Branch-Id": branch };
  const post = async (path, data) => (await (await context.request.post(BASE + "/api" + path, { headers: H, data })).json());
  const cust = (await post("/customers", { partyType: "individual", partyName: "Ravi Kumar", villageTown: "Narava", district: "Visakhapatnam", state: "Andhra Pradesh", pinCode: "530027", mobile: "9876543210", pan: "ABCDE1234F" })).id;
  const veh = (await post("/vehicles", { category: "two_wheeler", manufacturer: "Hero", model: "Splendor", wheels: "2", vehicleType: "transport", condition: "new", engineNo: "ENGUI00001", chassisNo: "CHASUI00001", registrationNo: "AP39AB1111", customerId: cust })).id;
  const acc = (await post("/finance/accounts", { customerId: cust, vehicleId: veh, financeDate: istDate(-70), downPayment: "20000", financeAmount: "100000", interestRate: "12", interestMethod: "flat", frequency: "monthly", installments: "12", firstInstallmentDate: istDate(-40), paymentMode: "cash", chargesFinanced: false })).id;
  await context.request.post(BASE + `/api/finance/accounts/${acc}/status`, { headers: H, data: { to: "active" } });
  const dlg = () => page.locator("div[role=dialog]");
  const acct = (code, name) => `${code} — ${name}`;
  const pick = async (label, text) => page.getByLabel(label, { exact: false }).first().selectOption({ label: text });
  const rec = async () => { await page.click('button:has-text("Record voucher")'); };
  const onView = () => page.waitForURL(/\/transactions\/vouchers\/[0-9a-f-]{36}$/, { timeout: 8000 });

  // ---------------- account master ----------------
  await page.goto(BASE + "/accounting");
  await page.waitForURL("**/accounting/accounts");
  step("account master lists the starting chart", await has("tbody tr", 13));
  step("system accounts are marked", await has("span:text-is('System')", 8));
  await page.fill('input[aria-label="Search accounts"]', "rent");
  step("search", await has("tbody tr", 1));
  await page.fill('input[aria-label="Search accounts"]', "");
  await page.selectOption('select[aria-label="Filter by kind"]', "bank");
  step("filter by kind", await has("tbody tr", 1));
  await page.selectOption('select[aria-label="Filter by kind"]', "");
  step("system accounts cannot be deleted from the screen", await has("button[aria-label='Delete Cash in Hand']", 0));
  await page.click('button:has-text("New account")');
  await page.click('div[role=dialog] button:has-text("Save")');
  step("code and name required", await has("text=Code is required") || await has("text=Code may use"));
  await dlg().getByLabel("Code").fill("tst-1");
  await dlg().getByLabel("Name").fill("Test Account");
  await page.click('div[role=dialog] button:has-text("Save")');
  step("account created", await has("text=Account created."));
  await page.fill('input[aria-label="Search accounts"]', "TST");
  step("new account listed (code upper-cased)", await has("td:text-is('TST-1')"));
  await page.click('button:has-text("New account")');
  await dlg().getByLabel("Code").fill("TST-1"); await dlg().getByLabel("Name").fill("Another");
  await page.click('div[role=dialog] button:has-text("Save")');
  step("duplicate code is explained beside the field", await has("text=already exists"));
  await page.click('div[role=dialog] button:has-text("Cancel")');
  await page.click("button[aria-label='Delete Test Account']");
  await page.click('div[role=dialog] button:has-text("Delete account")');
  step("unused account deleted", await has("text=Account deleted.") && await has("td:text-is('TST-1')", 0));
  await page.fill('input[aria-label="Search accounts"]', "");
  await page.click("button[aria-label='Edit Cash in Hand']");
  step("system account: code and nature locked", await dlg().getByLabel("Code").isDisabled() && await dlg().getByLabel("Nature").isDisabled());
  await page.click('div[role=dialog] button:has-text("Cancel")');

  // ---------------- payment voucher ----------------
  await page.goto(BASE + "/transactions/vouchers/new?type=payment");
  await rec();
  step("empty payment explains what is missing", await has("text=Choose the cash or bank account the money is paid from") && await has("text=Amount is required"));
  await pick("Paid from", acct("CASH", "Cash in Hand"));
  await pick("Paid to 1", acct("RENT-EXP", "Rent"));
  await page.getByLabel("Amount (₹)").first().fill("1000.50");
  await page.getByLabel("Narration").fill("April rent");
  await rec(); await onView();
  step("payment recorded as PV000001", await has("text=PV000001 recorded."));
  step("voucher shows balanced debit and credit", await has("article td:has-text('Rent')") && (await page.locator("article tr.font-bold td").allInnerTexts()).filter((t) => t.includes("1,000.50")).length === 2);
  step("amount in words printed", await has("article:has-text('Rupees One Thousand')"));
  const font = await page.locator("article").evaluate((el) => getComputedStyle(el).fontFamily);
  step("voucher is in Times New Roman", /Times New Roman/.test(font), font);
  step("print and reverse offered", await has("button:has-text('Print')") && await has("button:has-text('Reverse')"));
  const pvUrl = page.url();

  // ---------------- journal ----------------
  await page.goto(BASE + "/transactions/vouchers/new?type=journal");
  await pick("Account 1", acct("RENT-EXP", "Rent"));
  await page.getByLabel("Debit (₹)").first().fill("500");
  await pick("Account 2", acct("CAPITAL", "Capital Account"));
  await page.getByLabel("Credit (₹)").nth(1).fill("400");
  step("unbalanced journal shows the difference and cannot be saved", await has("text=Difference ₹100.00") && await page.locator('button:has-text("Record voucher")').isDisabled());
  await page.getByLabel("Credit (₹)").nth(1).fill("500");
  step("balanced journal says so", await some("p:has-text('Balanced')") && await page.locator('button:has-text("Record voucher")').isEnabled());
  await page.getByLabel("Narration").fill("Owner pays rent");
  await rec(); await onView();
  step("journal recorded as JV000001", await has("text=JV000001 recorded."));

  // ---------------- receipt voucher ----------------
  await page.goto(BASE + "/transactions/vouchers/new?type=receipt");
  await pick("Received into", acct("CASH", "Cash in Hand"));
  await pick("Received from 1", acct("CAPITAL", "Capital Account"));
  await page.getByLabel("Amount (₹)").first().fill("5000");
  await rec(); await onView();
  step("receipt voucher recorded as RV000001", await has("text=RV000001 recorded."));

  // ---------------- contra ----------------
  await page.goto(BASE + "/transactions/vouchers/new?type=contra");
  await pick("From account", acct("CASH", "Cash in Hand"));
  await pick("To account", acct("CASH", "Cash in Hand"));
  await page.getByLabel("Amount (₹)").fill("200");
  await rec();
  step("contra to the same account is refused beside the field", await has("text=Choose a different account"));
  await pick("To account", acct("BANK", "Bank Account"));
  await rec(); await onView();
  step("contra recorded as CV000001", await has("text=CV000001 recorded."));
  await page.goto(BASE + "/transactions/vouchers/new?type=contra");
  await page.getByLabel("From account").locator("option").nth(2).waitFor({ state: "attached" });
  const opts = await page.getByLabel("From account").locator("option").allInnerTexts();
  step("contra offers only cash and bank accounts", opts.length === 3 && opts.every((o) => !/Rent|Capital/.test(o)), opts.join("|"));
  await page.goto(BASE + "/transactions/vouchers/new?type=payment");
  await page.getByLabel("Paid to 1").locator("option").nth(3).waitFor({ state: "attached" });
  const popts = await page.getByLabel("Paid to 1").locator("option").allInnerTexts();
  step("payment lines never offer cash, bank or the receivable", popts.every((o) => !/CASH|BANK|HPREC/.test(o)) && popts.length > 3, popts.join("|"));

  // ---------------- customer receipt posts to the books ----------------
  const rc = await (await context.request.post(BASE + "/api/transactions/receipts", { headers: H, data: { accountId: acc, receiptDate: istDate(0), amount: "3000", paymentMode: "cash", idempotencyKey: crypto.randomUUID() } })).json();

  // ---------------- register + reverse ----------------
  await page.goto(BASE + "/transactions/vouchers");
  step("register lists all six entries (five vouchers and the loan disbursement)", await has("tbody tr", 6));
  await page.selectOption('select[aria-label="Filter by voucher type"]', "journal");
  step("filter by type", await has("tbody tr", 1));
  await page.selectOption('select[aria-label="Filter by voucher type"]', "");
  await page.fill('input[aria-label="Search vouchers"]', "PV0");
  step("search by number", await has("tbody tr", 1));
  await page.fill('input[aria-label="Search vouchers"]', "");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('button:has-text("Export CSV")')]);
  step("register exports CSV", /vouchers\.csv/.test(dl.suggestedFilename()));
  await page.goto(BASE + "/transactions/vouchers?type=collection").catch(() => {});
  await page.selectOption('select[aria-label="Filter by voucher type"]', "collection");
  await page.click(`button[aria-label='View ${rc.receiptNo}']`);
  await page.waitForURL(/\/transactions\/vouchers\/[0-9a-f-]{36}$/);
  step("customer-receipt entry: debit cash, credit receivable, linked to the receipt", await has("article td:has-text('Cash in Hand')") && await has("article td:has-text('Hire Purchase Receivable')") && await has("a:has-text('Open the receipt')"));
  step("customer-receipt entry cannot be reversed here", await has("button:has-text('Reverse')", 0));

  await page.goto(pvUrl);
  await page.click('button:has-text("Reverse")');
  await page.click('div[role=dialog] button:has-text("Reverse voucher")');
  step("reason required", await has("div[role=dialog] [role=alert]"));
  await page.fill('div[role=dialog] textarea', "Posted to the wrong month");
  await page.click('div[role=dialog] button:has-text("Reverse voucher")');
  step("reversed with the reason shown, no longer reversible", await has("text=Posted to the wrong month") && await has("button:has-text('Reverse')", 0) && await has("article:has-text('(Reversed)')"));
  await page.goto(BASE + "/transactions/vouchers");
  await page.selectOption('select[aria-label="Filter by status"]', "reversed");
  step("filter reversed", await has("tbody tr", 1));

  // ---------------- books and reports ----------------
  await page.goto(BASE + "/accounting/cash-book");
  step("cash book: opening and closing balance shown", await some("text=Opening balance") && await some("text=Closing balance"));
  step("cash book closing = 5,000 + 3,000 - 200 (reversed payment ignored)", await some("td:has-text('7,800.00')"));
  step("reversed payment is not in the cash book", await has("a:has-text('PV000001')", 0));
  await page.goto(BASE + "/accounting/bank-book");
  step("bank book shows the transfer", await some("td:has-text('200.00')") && await some("a:has-text('CV000001')"));
  await page.goto(BASE + "/accounting/ledger");
  step("general ledger asks for an account", await has("text=Choose an account to see its ledger"));
  await page.getByLabel("Account", { exact: true }).selectOption({ label: acct("CAPITAL", "Capital Account") });
  step("general ledger: capital credited by both vouchers", await has("a:has-text('JV000001')") && await has("a:has-text('RV000001')") && await some("td:has-text('5,500.00')"));
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.click('button:has-text("CSV")')]);
  step("ledger exports CSV", /\.csv$/.test(dl2.suggestedFilename()));
  await page.goto(BASE + "/accounting/trial-balance");
  step("trial balance agrees", await has("text=The trial balance agrees"));
  step("trial balance lists the accounts used", await has("td:has-text('Cash in Hand')") && await has("td:has-text('Hire Purchase Receivable')") && await has("td:has-text('Capital Account')"));
  await page.goto(BASE + "/accounting/day-book");
  step("day book shows today's vouchers with lines", await has("a:has-text('JV000001')") && await has("a:has-text('" + rc.receiptNo + "')") && await has("text=Total debit"));
  step("day book flags the reversed voucher", await some("span.rounded:text-is('Reversed')"));
  await page.goto(BASE + "/accounting/customer-ledger");
  await page.click('input[role="combobox"]');
  await page.fill('input[role="combobox"]', "Ravi");
  await page.click('li[role="option"]:first-child');
  step("customer ledger shows demand against receipts", await has("p:text-is('Received')") && await has("a:has-text('" + rc.receiptNo + "')"));
  await page.goto(BASE + "/accounting/outstanding");
  step("outstanding balances list the live account", await some("tbody tr") && await some("a:has-text('FA000001'), td:has-text('FA000001')"));
  await page.goto(BASE + "/accounting/closures");
  step("account closure page loads with an honest empty state", await has("h1:has-text('Account Closure')") && await has("[role=alert]", 0));
  step("sidebar has the accounting links", await some("a[href='/accounting/trial-balance']"));
  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
