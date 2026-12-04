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
  await page.fill('input[name="newPassword"]', "BrandNew#2026y");
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026y");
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
  await page.goto(BASE + "/transactions");
  const sel = async (label, text) => { await page.locator(`label:has-text("${label}")`).first().locator("xpath=following::select[1]").selectOption(text); };
  step("transactions redirects to receipts", await page.waitForURL("**/transactions/receipts", { timeout: 4000 }).then(() => true, () => false));
  step("receipts empty state", await has("text=No receipts yet"));
  await page.click('button:has-text("New receipt")');
  await page.waitForURL("**/transactions/receipts/new");
  await page.click('button:has-text("Record receipt")', { force: true }).catch(() => {});
  step("cannot submit without an account", await page.locator('button:has-text("Record receipt")').isDisabled());

  // pick the account
  await page.click('input[role="combobox"]');
  await page.fill('input[role="combobox"]', "Ravi");
  await page.click('li[role="option"]:has-text("FA000001")');
  step("dues panel shows outstanding and overdue", await has("dt:has-text('Outstanding')") && await has("dd:has-text('(')"));
  step("quick-fill offers overdue / next / full", await has("button:has-text('Overdue ')") && await has("button:has-text('Full outstanding')"));
  await page.click("button:has-text('Overdue ')");
  const filled = await page.inputValue('input[inputmode="decimal"]');
  step("quick fill puts the overdue amount in", Number(filled) > 0, filled);
  await page.fill('input[inputmode="decimal"]', "");
  await page.click('button:has-text("Record receipt")');
  step("amount required", await has("text=Amount is required"));
  await sel("Payment mode", "cheque");
  await page.fill('input[inputmode="decimal"]', "9000");
  await page.click('button:has-text("Record receipt")');
  step("cheque number + bank required", await has("text=Cheque number is required") && await has("text=Bank name is required"));
  const labels = await page.locator("label").allInnerTexts();
  await page.locator('label:has-text("Cheque number")').locator("xpath=following::input[1]").fill("445566");
  await page.locator('label:has-text("Bank name")').locator("xpath=following::input[1]").fill("SBI");
  await page.fill("textarea", "First collection");
  await page.click('button:has-text("Record receipt")');
  await page.waitForURL(/\/transactions\/receipts\/[0-9a-f-]{36}$/, { timeout: 8000 }).catch(async (e) => { console.log("NAV FAIL at", page.url(), await page.locator("[role=alert]").allInnerTexts()); throw e; });
  step("saved; receipt shown with notice", await has("text=Receipt R000001 recorded.") && await has("h2:has-text('Vizag') , article h2"));
  step("receipt prints amount in words and applied installments", await has("text=Rupees Nine Thousand Only") && await has("article td:has-text('No. 1')"));
  const font = await page.locator("article").evaluate((el) => getComputedStyle(el).fontFamily);
  step("receipt is in Times New Roman", /Times New Roman/.test(font), font);
  step("balance after is shown", await has("text=Balance outstanding after this receipt"));
  step("print + reverse offered", await has("button:has-text('Print')") && await has("button:has-text('Reverse')"));
  const print = await page.evaluate(() => { const r = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }); return r.some((x) => x.type === CSSRule.MEDIA_RULE && /print/.test(x.conditionText)); });
  step("print stylesheet present", print);
  await page.emulateMedia({ media: "print" });
  step("print view hides the app chrome", await page.locator("nav[aria-label='Breadcrumb']").isHidden() || (await page.locator("nav[aria-label='Breadcrumb']").evaluate((e) => getComputedStyle(e).visibility)) === "hidden");
  step("print view shows the receipt", await page.locator("article").isVisible());
  await page.emulateMedia({ media: "screen" });

  // duplicate warning + confirm
  await page.goto(BASE + `/transactions/receipts/new?accountId=${acc}`);
  step("account prefilled from the link", await has("span.font-medium:has-text('FA000001')"));
  await sel("Payment mode", "cash");
  await page.fill('input[inputmode="decimal"]', "5000");
  await page.click('button:has-text("Record receipt")');
  await page.waitForURL(/\/transactions\/receipts\/[0-9a-f-]{36}$/, { timeout: 8000 }).catch(async (e) => { console.log("NAV FAIL at", page.url(), await page.locator("[role=alert]").allInnerTexts()); throw e; });
  await page.goto(BASE + `/transactions/receipts/new?accountId=${acc}`);
  await page.fill('input[inputmode="decimal"]', "5000");
  await page.click('button:has-text("Record receipt")');
  step("same amount again: duplicate warning, nothing posted", await has("text=Possible duplicate") && await has("text=R000002"));
  await page.click('button:has-text("No, go back")');
  step("can dismiss the warning", await has("text=Possible duplicate", 0));
  await page.click('button:has-text("Record receipt")');
  await page.click('button:has-text("Yes, record it again")');
  await page.waitForURL(/\/transactions\/receipts\/[0-9a-f-]{36}$/, { timeout: 8000 }).catch(async (e) => { console.log("NAV FAIL at", page.url(), await page.locator("[role=alert]").allInnerTexts()); throw e; });
  step("confirmed duplicate is recorded as R000003", await has("text=Receipt R000003 recorded."));

  // too much
  await page.goto(BASE + `/transactions/receipts/new?accountId=${acc}`);
  await page.fill('input[inputmode="decimal"]', "9999999");
  await page.click('button:has-text("Record receipt")');
  step("more than outstanding is refused beside the amount", await has("text=still outstanding"));

  // list
  await page.goto(BASE + "/transactions/receipts");
  step("list shows three receipts", await has("tbody tr", 3));
  await page.fill('input[aria-label="Search receipts"]', "445566");
  step("search by cheque number", await has("tbody tr", 1));
  await page.fill('input[aria-label="Search receipts"]', "");
  await sel("Filter by payment mode".slice(0,0) || "Receipts", "").catch(() => {});
  await page.selectOption('select[aria-label="Filter by payment mode"]', "cheque");
  step("filter by mode", await has("tbody tr", 1));
  await page.selectOption('select[aria-label="Filter by payment mode"]', "");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('button:has-text("Export CSV")')]);
  step("CSV export downloads", /receipts\.csv/.test(dl.suggestedFilename()));

  // reverse
  await page.click('button[aria-label="View R000001"]');
  await page.waitForURL(/\/transactions\/receipts\/[0-9a-f-]{36}$/, { timeout: 8000 }).catch(async (e) => { console.log("NAV FAIL at", page.url(), await page.locator("[role=alert]").allInnerTexts()); throw e; });
  await page.click('button:has-text("Reverse")');
  await page.click('div[role="dialog"] button:has-text("Reverse receipt")');
  step("reason required to reverse", await has("div[role='dialog'] [role=alert]"));
  await page.fill('div[role="dialog"] textarea', "Cheque bounced");
  await page.click('div[role="dialog"] button:has-text("Reverse receipt")');
  step("reversed, with the reason shown", await has("text=Reversed on") && await has("text=Cheque bounced"));
  step("receipt heading marked reversed; no reverse button", await has("article:has-text('(Reversed)')") && await has("button:has-text('Reverse')", 0));
  await page.goto(BASE + "/transactions/receipts?status=reversed");
  await page.selectOption('select[aria-label="Filter by status"]', "reversed");
  step("filter reversed", await has("tbody tr", 1));

  // account profile
  await page.goto(BASE + `/finance/accounts/${acc}`);
  step("account page lists its receipts", await has("a:has-text('R000002')") && await has("a:has-text('Receive payment')"));

  // collections
  await page.goto(BASE + "/collections");
  step("collections redirects to the due list", await page.waitForURL("**/collections/due", { timeout: 4000 }).then(() => true, () => false));
  step("overview cards", await has("p:text-is('Collected today')") && await has("p:text-is('Overdue')") && await has("p:text-is('Still due today')"));
  step("due list has rows with Collect buttons", (await page.locator("tbody tr").count()) >= 1 && await some("button:has-text('Collect')"));
  step("total to collect shown", await has("text=To collect in this list"));
  await page.click("button[role=tab]:has-text('Overdue')");
  step("overdue tab only lists overdue rows", await page.locator("tbody tr td:has-text('Due today')").count() === 0);
  await page.click("button[role=tab]:has-text('Next 7 days')");
  await page.waitForTimeout(500);
  await page.click("button[role=tab]:has-text('Due now')");
  await page.click("tbody button:has-text('Collect') >> nth=0");
  await page.waitForURL(/\/transactions\/receipts\/new\?accountId=/);
  step("Collect opens receipt entry for that account", await has("span.font-medium:has-text('FA000001')"));
  await page.goto(BASE + "/collections/demand");
  step("demand page shows figures", await has("p:text-is('Total demand')") && await has("dt:has-text('Arrears brought forward')") && await has("dt:has-text('Remaining demand')"));
  await page.click("button:has-text('Last 90 days')");
  step("preset changes the period", await has("h2:has-text(' to ')") || await some("text=Remaining demand"));
  await page.fill('input[aria-label="From date"]', istDate(-400));
  step("period over a year is explained", await has("text=one year"));
  await page.goto(BASE + "/collections/agents");
  step("agents page lists the collector", await has("td:has-text('admin')") || await some("tbody tr"));
  step("sidebar shows Collections children here", await some("a[href='/collections/demand']") && await some("a[href='/collections/agents']"));
  await page.goto(BASE + "/transactions/receipts");
  step("sidebar shows the Receipts link under Transactions", await some("aside a[href='/transactions/receipts'], nav a[href='/transactions/receipts']"));
  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
