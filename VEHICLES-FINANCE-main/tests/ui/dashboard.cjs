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
  await page.fill('input[name="newPassword"]', "BrandNew#2026z");
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026z");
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
  await page.goto(BASE + "/dashboard");
  step("dashboard shows the branch position", await has("text=Branch position as on"));
  step("outstanding card is real money", await has("p:text-is('Outstanding on live accounts')") && (await page.locator("p:text-is('Outstanding on live accounts') + p").innerText()).includes("₹"));
  step("overdue is shown in red and non-zero", await page.locator("p:text-is('Overdue') + p.text-bad").count() === 1);
  step("no receipts yet: empty states are honest", await has("text=No receipts yet.") && await has("text=Collected today"));
  step("trend chart has 30 bars and a label", await has("svg[role=img] rect", 30) && await has("svg[role=img][aria-label*='by day']"));
  step("needs-attention lists pending accounts only if any", await has("text=waiting to be activated", 0));

  // take a payment through the API, then the dashboard must reflect it
  const rc = await (await context.request.post(BASE + "/api/transactions/receipts", { headers: H, data: { accountId: acc, receiptDate: istDate(0), amount: "7000", paymentMode: "cash", idempotencyKey: crypto.randomUUID() } })).json();
  await page.goto(BASE + "/dashboard");
  step("collected today shows the receipt", await has("p:text-is('Collected today') + p:has-text('7,000')"));
  step("latest receipts lists it", await has("a:has-text('" + rc.receiptNo + "')"));
  step("last trend bar is the tallest", await page.locator("svg[role=img] rect").last().evaluate((r) => Number(r.getAttribute("height")) > 100));
  step("largest overdue lists the account", await has("a:has-text('FA000001')"));
  await page.click("a:has-text('FA000001')");
  await page.waitForURL(/\/finance\/accounts\//);
  step("drill-through opens the account", await has("text=Account FA000001"));

  // date range filter
  await page.goto(BASE + "/dashboard");
  step("defaults to the last 30 days", await has("button[aria-pressed=true]:has-text('Last 30 days')") && await has("svg[role=img] rect", 30));
  await page.click("button:has-text('Today')");
  step("Today: one bar, collected in the period = 7,000", await has("svg[role=img] rect", 1) && await has("p:text-is('Collected in the period') + p:has-text('7,000')"));
  await page.click("button:has-text('This week')");
  step("This week: at most 7 bars", (await page.locator("svg[role=img] rect").count()) <= 7 && (await page.locator("svg[role=img] rect").count()) >= 1);
  await page.click("button:has-text('This financial year')");
  step("This financial year: grouped by month", await has("svg[role=img][aria-label*='by month']") && (await page.locator("svg[role=img] rect").count()) <= 12);
  step("financial-year disbursement is real money", (await page.locator("p:text-is('Finance disbursed in the period') + p").innerText()).includes("₹") && await some("text=accounts activated"));
  await page.click("button:has-text('Custom range')");
  step("custom range reveals date inputs", await has('input[aria-label="From date"]') && await has('input[aria-label="To date"]'));
  await page.fill('input[aria-label="From date"]', istDate(-3));
  await page.fill('input[aria-label="To date"]', istDate(0));
  step("custom range: four bars", await has("svg[role=img] rect", 4));
  step("falling-due-soon panel present", await has("h2:has-text('Falling due in the next 7 days')") || await some("text=Falling due in the next 7 days"));

  // alert links arrive with their filter already applied
  await context.request.post(BASE + "/api/vehicles", { headers: H, data: { category: "two_wheeler", manufacturer: "Bajaj", model: "Pulsar", wheels: "2", vehicleType: "transport", condition: "used", engineNo: "ENGDASH001", chassisNo: "CHDASH000000001", insuranceDueDate: istDate(-5) } });
  await page.goto(BASE + "/dashboard");
  step("expired insurance alert", await has("a:has-text('vehicles with expired insurance')"));
  await page.click("a:has-text('vehicles with expired insurance')");
  await page.waitForURL(/insurance=expired/);
  step("vehicle list opens already filtered to expired", await has("tbody tr", 1) && (await page.locator('select[aria-label*="nsurance"]').inputValue()) === "expired");
  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
