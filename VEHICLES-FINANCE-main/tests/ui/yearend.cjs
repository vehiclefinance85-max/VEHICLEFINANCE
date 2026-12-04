const { chromium } = require("playwright");
const BASE = "http://localhost:5173";
const results = [];
const step = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : " :: " + extra}`); };

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.includes("ERR_TUNNEL_CONNECTION_FAILED") || /status of (401|403|409|400|404)/.test(t)) return;
    problems.push("console: " + t);
  });
  const some = async (sel, timeout = 4000) => { const end = Date.now() + timeout; while (Date.now() < end) { if ((await page.locator(sel).count()) >= 1) return true; await page.waitForTimeout(100); } return false; };

  await page.goto(BASE + "/login");
  await page.fill('input[name="username"]', "admin");
  await page.fill('input[name="password"]', "ChangeMe#12345");
  await page.click('button:has-text("Sign in")');
  await page.waitForURL("**/account/password");
  await page.fill('input[name="currentPassword"]', "ChangeMe#12345");
  await page.fill('input[name="newPassword"]', "BrandNew#2026x");
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026x");
  await page.click('button:has-text("Update password")');
  await page.waitForURL("**/dashboard");

  const me = await (await context.request.get(BASE + "/api/auth/me")).json();
  const H = { "X-Branch-Id": me.user.branches[0].id };
  const accts = (await (await context.request.get(BASE + "/api/accounting/accounts/options", { headers: H })).json()).accounts;
  const id = (code) => accts.find((a) => a.code === code).id;
  const voucher = async (data) => (await context.request.post(BASE + "/api/accounting/vouchers", { headers: H, data: { idempotencyKey: crypto.randomUUID(), ...data } }));

  console.log("== navigation");
  await page.goto(BASE + "/accounting/opening-balances");
  step("sidebar lists the four new screens", (await some("a[href='/accounting/profit-loss']")) && (await some("a[href='/accounting/balance-sheet']")) && (await some("a[href='/accounting/opening-balances']")) && (await some("a[href='/accounting/year-end']")));

  console.log("== opening balances");
  step("form is offered when none are entered", await some("[data-testid=opening-form]"));
  await page.selectOption("[data-testid=opening-form] select >> nth=0", "2025");
  await page.selectOption("select[aria-label='Account 1']", { label: "CASH — Cash in Hand" });
  await page.fill("input[aria-label='Debit 1']", "1,00,000");
  await page.selectOption("select[aria-label='Account 2']", { label: "CAPITAL — Capital Account" });
  await page.fill("input[aria-label='Credit 2']", "60000");
  step("totals show the difference", await some("[data-testid=opening-totals]:has-text('Difference')"));
  step("save is disabled while unbalanced", await page.locator("button:has-text('Save opening balances')").isDisabled());
  await page.fill("input[aria-label='Credit 2']", "1,00,000");
  step("totals agree", await some("[data-testid=opening-totals]:has-text('Agree')"));
  await page.click("button:has-text('Save opening balances')");
  step("saved balances are shown with their number", (await some("[data-testid=opening-saved]")) && (await some("text=OB000001")));
  step("saved view shows the books start 01-04-2025", await some("text=01-04-2025") || await some("text=1 Apr 2025") || await some("text=/Entered .*2025/"));

  console.log("== a year of entries (through the API)");
  step("expense voucher", (await voucher({ type: "payment", voucherDate: "2025-08-10", accountId: id("CASH"), lines: [{ accountId: id("OFFICE-EXP"), amount: "10000" }] })).status() === 201);
  step("income voucher", (await voucher({ type: "receipt", voucherDate: "2025-09-05", accountId: id("BANK"), lines: [{ accountId: id("INT-INC"), amount: "30000" }] })).status() === 201);

  console.log("== profit and loss");
  await page.goto(BASE + "/accounting/profit-loss");
  await page.fill("input[aria-label='From date']", "2025-04-01");
  await page.fill("input[aria-label='To date']", "2026-03-31");
  step("income and expenditure listed", (await some("[data-testid=profit-loss] >> text=Interest Income")) && (await some("[data-testid=profit-loss] >> text=Office Expenses")));
  step("net profit is 20,000", await some("[data-testid=profit-loss] tr:has-text('Net profit'):has-text('20,000.00')"));
  step("export button is offered", await some("button:has-text('Export CSV')"));

  console.log("== balance sheet");
  await page.goto(BASE + "/accounting/balance-sheet");
  await page.fill("input[aria-label='As on date']", "2026-03-31");
  step("it agrees", await some("[role=status]:has-text('The balance sheet agrees')"));
  step("assets total 1,20,000", await some("[data-testid=balance-sheet] tr:has-text('Total assets'):has-text('1,20,000.00')"));
  step("unclosed profit is shown before closing", await some("text=Profit of years not yet closed"));

  console.log("== year-end closing");
  await page.goto(BASE + "/accounting/year-end");
  step("2025-26 is ready to close", await some("[data-testid=fy-2025]:has-text('Ready to close')"));
  step("this year is in progress with no button", (await some("[data-testid=fy-2026]:has-text('In progress')")) && (await page.locator("[data-testid=fy-2026] button").count()) === 0);
  await page.click("[data-testid=fy-2025] button:has-text('Close year')");
  step("confirmation says what will happen", await some("text=will be moved to Retained Earnings") && await some("text=20,000.00"));
  await page.click("[role=dialog] button:has-text('Close year')");
  step("year shows closed with its closing voucher", await some("[data-testid=fy-2025]:has-text('Closed')") && await some("[data-testid=fy-2025]:has-text('YC000001')"));
  step("no Close button once closed", (await page.locator("[data-testid=fy-2025] button:has-text('Close year')").count()) === 0);
  const blocked = await voucher({ type: "payment", voucherDate: "2025-12-01", accountId: id("CASH"), lines: [{ accountId: id("OFFICE-EXP"), amount: "100" }] });
  step("entries in the closed year are refused", blocked.status() === 409 && (await blocked.text()).includes("is closed"));
  await page.goto(BASE + "/accounting/profit-loss");
  await page.fill("input[aria-label='From date']", "2025-04-01");
  await page.fill("input[aria-label='To date']", "2026-03-31");
  step("a closed year still reports its profit", await some("[data-testid=profit-loss] tr:has-text('Net profit'):has-text('20,000.00')"));
  await page.goto(BASE + "/accounting/balance-sheet");
  await page.fill("input[aria-label='As on date']", "2026-03-31");
  step("after closing, the sheet shows Retained Earnings and no unclosed profit", (await some("[data-testid=balance-sheet] >> text=Retained Earnings")) && (await page.locator("text=Profit of years not yet closed").count()) === 0);

  console.log("== reopening");
  await page.goto(BASE + "/accounting/year-end");
  await page.click("[data-testid=fy-2025] button:has-text('Reopen')");
  await page.click("[role=dialog] button:has-text('Reopen year')");
  step("reason is required", await some("text=Give a reason"));
  await page.fill("[role=dialog] input[maxlength='300']", "Missed an expense");
  await page.click("[role=dialog] button:has-text('Reopen year')");
  step("year is ready to close again", await some("[data-testid=fy-2025]:has-text('Ready to close')"));
  const open = await voucher({ type: "payment", voucherDate: "2025-12-01", accountId: id("CASH"), lines: [{ accountId: id("OFFICE-EXP"), amount: "100" }] });
  step("entries are accepted again", open.status() === 201);

  console.log("== opening balances can be reversed");
  await page.goto(BASE + "/accounting/opening-balances");
  await page.click("button:has-text('Reverse')");
  await page.fill("[role=dialog] input[maxlength='300']", "Re-entering");
  await page.click("[role=dialog] button:has-text('Reverse')");
  step("form is offered again after reversal", await some("[data-testid=opening-form]"));

  step("no console errors or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r).length;
  console.log(`RESULT pass=${results.length - failed} fail=${failed}`);
})().catch((e) => { console.log("CRASH " + e.message); console.log("RESULT pass=0 fail=1"); process.exit(1); });
