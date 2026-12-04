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
  page.on("response", (r) => { if (r.status() === 403) console.log("403 from", r.request().method(), r.url()); });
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

  const me = await (await context.request.get(BASE + "/api/auth/me")).json();
  const branch = me.user.branches[0].id;
  const H = { "X-Branch-Id": branch };
  const post = async (path, data) => (await (await context.request.post(BASE + "/api" + path, { headers: H, data })).json());
  await page.addInitScript(() => { window.print = () => undefined; });

  // ---- navigation
  await page.goto(BASE + "/dashboard");
  step("sidebar shows the product name until a company is set", await some("aside >> text=Vehicle Finance ERP"));
  await page.click("aside >> text=Administration");
  step("administration group has Users, Audit Log, Roles", await some("aside a:has-text('Users')") && await some("aside a:has-text('Audit Log')") && await some("aside a:has-text('Roles and Permissions')"));

  // ---- settings
  await page.goto(BASE + "/settings");
  step("settings: company form and live system figures", await some("h1:has-text('Settings')") && await some("[data-testid=system-info]"));
  step("system figures are real", (await page.locator("[data-testid=system-info]").innerText()).includes("15 applied") && (await page.locator("[data-testid=system-info]").innerText()).includes("PostgreSQL"));
  await page.getByLabel("Company name").fill("Sri Lakshmi Finance");
  await page.getByLabel("Registered address").fill("Door 4-5, Main Road, Narava");
  await page.getByLabel("Email").fill("not-an-email");
  await page.click("button:has-text('Save')");
  step("bad email is refused before saving", await some("text=Enter a valid email"));
  await page.getByLabel("Email").fill("office@srilakshmi.example");
  await page.getByLabel("Receipt footer").fill("Subject to Visakhapatnam jurisdiction");
  await page.click("button:has-text('Save')");
  step("saved", await some("[role=status]:has-text('Company profile saved')"));
  step("sidebar shows the company name at once", await some("aside >> text=Sri Lakshmi Finance"));
  await page.reload();
  step("persists across a reload", await some("aside >> text=Sri Lakshmi Finance") && (await page.getByLabel("Company name").inputValue()) === "Sri Lakshmi Finance");

  // ---- printed documents carry it
  const cust = (await post("/customers", { partyType: "individual", partyName: "Ravi Kumar", villageTown: "Narava", district: "Visakhapatnam", state: "Andhra Pradesh", pinCode: "530027", mobile: "9876543210", pan: "ABCDE1234F" })).id;
  const veh = (await post("/vehicles", { category: "two_wheeler", manufacturer: "Hero", model: "Splendor", wheels: "2", vehicleType: "transport", condition: "new", engineNo: "ENGAD00001", chassisNo: "CHASAD0001", registrationNo: "AP39AB2222", customerId: cust })).id;
  const acc = (await post("/finance/accounts", { customerId: cust, vehicleId: veh, financeDate: istDate(-70), downPayment: "20000", financeAmount: "100000", interestRate: "12", interestMethod: "flat", frequency: "monthly", installments: "12", firstInstallmentDate: istDate(-40), paymentMode: "cash", chargesFinanced: false })).id;
  await context.request.post(BASE + `/api/finance/accounts/${acc}/status`, { headers: H, data: { to: "active" } });
  const rc = await (await context.request.post(BASE + "/api/transactions/receipts", { headers: H, data: { accountId: acc, receiptDate: istDate(0), amount: "2000", paymentMode: "cash", idempotencyKey: crypto.randomUUID() } })).json();
  console.log("receipt response", JSON.stringify(rc));
  await page.goto(BASE + `/transactions/receipts/${rc.id}`);
  await page.waitForSelector("article[aria-label=Receipt]", { timeout: 8000 }).catch(async () => { await page.screenshot({ path: S + "/shot_receipt_fail.png" }); });
  step("receipt prints the company name and footer", await some("article[aria-label=Receipt] >> text=SRI LAKSHMI FINANCE") === true || (await page.locator("article[aria-label=Receipt]").innerText()).toLowerCase().includes("sri lakshmi finance"));
  step("…and the footer line", (await page.locator("article[aria-label=Receipt]").innerText()).includes("Subject to Visakhapatnam jurisdiction"));

  // ---- users
  await page.goto(BASE + "/administration/users");
  step("users list shows the signed-in admin without row actions", await has("tbody tr", 1) && await has("tbody tr button", 0));
  await page.click("button:has-text('New user')");
  await page.getByLabel("Username").fill("agent.one");
  await page.getByLabel("Full name").fill("Anil Agent");
  await page.getByLabel("Role").selectOption("collection_agent");
  await page.getByLabel("Temporary password").fill("weak");
  await page.locator("[role=dialog] button:has-text('Save'), .fixed button:has-text('Save')").first().click();
  step("weak password shown, nothing created", await some("text=Please correct the highlighted fields") && await some("text=Use at least 10 characters"));
  await page.getByLabel("Temporary password").fill("Temp#Pass2026x");
  await page.locator(".fixed button:has-text('Save')").first().click();
  step("a branch is required for a branch role", await some("text=Assign at least one branch") && await has("tbody tr", 1));
  await page.getByLabel(me.user.branches[0].name).check();
  await page.locator(".fixed button:has-text('Save')").first().click();
  step("user created with a notice", await some("[role=status]:has-text('User created')") && await has("tbody tr", 2));
  step("new user shows as must change password", await some("tr:has-text('Anil Agent') >> text=Must change password"));
  step("branch shown", await some(`tr:has-text('Anil Agent') >> text=${me.user.branches[0].name}`));
  await page.click("button:has-text('New user')");
  await page.getByLabel("Username").fill("agent.one");
  await page.getByLabel("Full name").fill("Duplicate Person");
  await page.getByLabel("Temporary password").fill("Temp#Pass2026x");
  await page.getByLabel(me.user.branches[0].name).check();
  await page.locator(".fixed button:has-text('Save')").first().click();
  step("duplicate username is refused with a message", await some("[role=alert]") && await has("tbody tr", 2));
  await page.keyboard.press("Escape");
  await page.click("button[aria-label='Edit Anil Agent']");
  step("edit: username locked", await page.getByLabel("Username").isDisabled());
  await page.getByLabel("Full name").fill("Anil K Agent");
  await page.locator(".fixed button:has-text('Save')").first().click();
  step("rename saved without signing them out", await some("[role=status]:has-text('User updated.')") && await some("tr:has-text('Anil K Agent')"));
  await page.click("button[aria-label='Edit Anil K Agent']");
  await page.getByLabel("Role").selectOption("finance_officer");
  await page.locator(".fixed button:has-text('Save')").first().click();
  step("role change: told they were signed out", await some("[role=status]:has-text('signed out')"));
  await page.click("button[aria-label='Reset password for Anil K Agent']");
  await page.getByLabel("Temporary password").fill("short");
  await page.locator(".fixed button:has-text('Reset password')").click();
  step("reset: weak password refused", await some("text=Use at least 10 characters"));
  await page.getByLabel("Temporary password").fill("Reset#Pass2026y");
  await page.locator(".fixed button:has-text('Reset password')").click();
  step("reset: saved", await some("[role=status]:has-text('Password reset')"));
  await page.click("button[aria-label='Deactivate Anil K Agent']");
  await page.locator(".fixed button:has-text('Deactivate')").click();
  step("deactivated", await some("tr:has-text('Anil K Agent') >> text=Inactive"));
  step("inactive user: reactivate offered, no sign-out button", await has("button[aria-label='Reactivate Anil K Agent']", 1) && await has("button[aria-label*='out everywhere']", 0));
  await page.click("button[aria-label='Reactivate Anil K Agent']");
  await page.locator(".fixed button:has-text('Reactivate')").click();
  step("reactivated", await some("tr:has-text('Anil K Agent') >> text=Must change password"));
  await page.screenshot({ path: S + "/shot_users.png" });

  // ---- the new user signs in elsewhere; sessions and access
  const ctx2 = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const login2 = await ctx2.request.post(BASE + "/api/auth/login", { data: { username: "agent.one", password: "Reset#Pass2026y" } });
  step("reset password works", login2.status() === 200);
  await ctx2.request.post(BASE + "/api/auth/change-password", { data: { currentPassword: "Reset#Pass2026y", newPassword: "Agent#Pass2026z", confirmPassword: "Agent#Pass2026z" } });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + "/settings");
  step("finance officer: settings page is refused plainly", await p2.locator("h1:has-text('You do not have access')").count() === 1 || await p2.locator("h1:has-text('You do not have access')").waitFor({ timeout: 4000 }).then(() => true, () => false));
  await p2.goto(BASE + "/administration/users");
  step("…and so is administration", await p2.locator("h1:has-text('You do not have access')").waitFor({ timeout: 4000 }).then(() => true, () => false));
  step("…and the menu hides both", await p2.locator("aside >> text=Administration").count() === 0 && await p2.locator("aside >> text=Settings").count() === 0);
  await p2.goto(BASE + "/account");
  step("anyone can open their account page", await p2.locator("h1:has-text('Account settings')").waitFor({ timeout: 4000 }).then(() => true, () => false));
  await ctx2.close();

  // ---- audit log
  await page.goto(BASE + "/administration/audit");
  step("audit log lists entries", await some("tbody tr") && await some("td:has-text('User created')"));
  await page.selectOption("select[aria-label='Filter by action']", "user_updated");
  step("filter by action", await some("td:has-text('User updated')") && await has("td:has-text('User created')", 0));
  await page.click("button[aria-label^='View entry']");
  step("entry detail shows before and after", await some("table[aria-label='Recorded values']") && await some("td:text-is('fullName')"));
  step("detail marks the changed value", (await page.locator("table[aria-label='Recorded values']").innerText()).includes("Anil K Agent"));
  await page.keyboard.press("Escape");
  await page.selectOption("select[aria-label='Filter by action']", "");
  await page.fill("input[aria-label='Search audit log']", "zzzzzz");
  step("no match: empty state", await some("text=No entries"));
  await page.fill("input[aria-label='Search audit log']", "");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("button:has-text('CSV')")]);
  await dl.saveAs(S + "/ui_audit.csv");
  const csv = require("fs").readFileSync(S + "/ui_audit.csv", "utf8");
  step("CSV export downloads the log", dl.suggestedFilename().startsWith("audit-log") && csv.includes("user_created") && !/password_hash|argon2/i.test(csv));
  await page.screenshot({ path: S + "/shot_audit.png" });

  // ---- roles
  await page.goto(BASE + "/administration/roles");
  step("roles: one block per role (7)", await has("section[aria-labelledby^='role-']", 7));
  step("auditor has no create or settings", await page.locator("section[aria-labelledby='role-auditor'] tr:has-text('Settings')").count() === 0);
  step("agent block is small", (await page.locator("section[aria-labelledby='role-collection_agent'] tbody tr").count()) <= 6);

  // ---- account
  const ctx3 = await browser.newContext();
  await ctx3.request.post(BASE + "/api/auth/login", { data: { username: "admin", password: "BrandNew#2026z" } });
  await page.goto(BASE + "/account");
  step("account: profile and two sessions", await some("dd:has-text('admin')") && await has("ul[aria-label='Active sessions'] li", 2));
  step("current session is marked and has no sign-out", await has("li:has-text('This session')", 1) && await has("ul[aria-label='Active sessions'] button:has-text('Sign out')", 1) );
  await page.click("ul[aria-label='Active sessions'] li:not(:has-text('This session')) button");
  step("other session signed out", await some("[role=status]:has-text('Session signed out')") && await has("ul[aria-label='Active sessions'] li", 1));
  step("…really: that browser is logged out", (await ctx3.request.get(BASE + "/api/auth/me")).status() === 401);
  await ctx3.close();
  await page.click("header button[aria-haspopup=menu]");
  step("top-bar menu has Account settings", await some("[role=menuitem]:has-text('Account settings')"));
  await page.keyboard.press("Escape");
  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
