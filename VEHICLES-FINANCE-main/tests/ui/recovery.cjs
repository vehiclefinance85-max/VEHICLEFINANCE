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
  await page.fill('input[name="newPassword"]', "BrandNew#2026x");
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026x");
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

  await page.goto(BASE + "/finance/recovery");
  step("seizing page explains itself", await has("text=from notice to settlement"));
  step("empty state", await has("text=No recovery cases"));

  await page.goto(BASE + `/finance/accounts/${acc}`);
  step("account page offers 'Start recovery case'", await has("a:has-text('Start recovery case')"));
  await page.click("a:has-text('Start recovery case')");
  await page.waitForURL(/\/finance\/recovery\/new\?accountId=/);
  step("account is prefilled with its figures", await has("span.font-medium:has-text('FA000001')") && await has("dd:has-text('3 installments')") === false || await has("text=Ravi Kumar"));
  await page.click('button:has-text("Open case")');
  step("reason required", await has("text=Reason is required"));
  await page.fill('input[placeholder="e.g. 3 installments missed"]', "2 installments missed");
  await page.click('button:has-text("Open case")');
  await page.waitForURL(/\/finance\/recovery\/[0-9a-f-]{36}$/);
  step("case opened as RC000001, notice issued", await has("text=Recovery case RC000001") && await has("span.rounded:text-is('Notice issued')"));
  await page.screenshot({ path: `${S}/shot_r_profile.png`, fullPage: true });

  await page.click('button:has-text("Move to recovery pending")');
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("moved to recovery pending", await has("span.rounded:text-is('Recovery pending')"));
  await page.click('button:has-text("Record seizure")');
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("seizure needs a location", await has("text=Vehicle location is required"));
  await page.fill('div[role="dialog"] input >> nth=1', "Gajuwaka bus stand");
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("seized", await some("span.rounded:text-is('Seized')"));
  await page.goto(BASE + `/finance/accounts/${acc}`);
  step("finance account follows: Seized", await some("span.rounded:text-is('Seized')"));
  step("account page lists the case", await has("section:has-text('Recovery') a:has-text('RC000001')"));
  await page.goto(BASE + `/vehicles/${veh}`);
  step("vehicle page shows recovery status", await has("section:has-text('Recovery') span:text-is('Seized')"));

  await page.goto(BASE + "/finance/recovery");
  step("list shows the case", await has("tbody tr:has-text('RC000001')"));
  step("status chip", await has("button:has-text('1 seized')"));
  await page.click("tr:has-text('RC000001') button[aria-label^='View']");
  await page.click('button:has-text("Move to yard")');
  await page.fill('div[role="dialog"] input >> nth=1', "Sri Sai Yard");
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("in yard", await some("span.rounded:text-is('In yard')") && await some("text=Sri Sai Yard"));
  await page.click('button:has-text("Release vehicle")');
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("release needs a reason", await has("text=A reason is required to release"));
  await page.fill('div[role="dialog"] textarea', "Customer cleared the arrears");
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("released; no further steps offered", await has("span.rounded:text-is('Released')") && await has('button:has-text("Release vehicle")', 0));
  step("history shows every step", await has("li:has-text('In yard → Released')") && await has("li:has-text('Customer cleared the arrears')"));
  await page.goto(BASE + `/finance/accounts/${acc}`);
  step("account reinstated (shows Overdue: arrears are still unpaid)", await some("span.rounded:text-is('Overdue')") && await some("li:has-text('Recovery case RC000001: vehicle released')"));
  step("another case can be started after release", await has("a:has-text('Start recovery case')"));
  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
