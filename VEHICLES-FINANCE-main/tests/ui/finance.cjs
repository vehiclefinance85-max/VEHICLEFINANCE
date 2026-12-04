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
  const mkCustomer = async (name, pan) => (await (await context.request.post(BASE + "/api/customers", { headers: H, data: { partyType: "individual", partyName: name, villageTown: "Narava", district: "Visakhapatnam", state: "Andhra Pradesh", pinCode: "530027", mobile: "9876543210", pan } })).json()).id;
  const mkVehicle = async (eng, chas, extra = {}) => (await (await context.request.post(BASE + "/api/vehicles", { headers: H, data: { category: "two_wheeler", manufacturer: "Hero", model: "Splendor", wheels: "2", vehicleType: "transport", condition: "new", engineNo: eng, chassisNo: chas, ...extra } })).json()).id;
  const cust1 = await mkCustomer("Ravi Kumar", "ABCDE1234F");
  const cust2 = await mkCustomer("Lakshmi Devi", "LMNOP9012Q");
  const vFree = await mkVehicle("ENGFREE001", "CHASFREE001", { registrationNo: "AP39AB1111" });
  await mkVehicle("ENGOTHER01", "CHASOTHER01", { customerId: cust2, registrationNo: "AP39AB2222" });

  // ---- purpose page + empty state
  await page.goto(BASE + "/finance");
  await page.waitForURL("**/finance/accounts");
  step("finance page explains its purpose", await has("text=ties a customer and a vehicle"));
  step("empty state shown", await has("text=No finance accounts yet"));
  await page.screenshot({ path: `${S}/shot_f_empty.png`, fullPage: true });

  // ---- form validation
  await page.click('button:has-text("New finance account") >> nth=0');
  await page.waitForURL("**/finance/accounts/new");
  step("vehicle picker waits for a customer", await has('input[placeholder="Choose a customer first"][disabled]'));
  step("schedule preview prompts for inputs", await has("text=Enter the finance amount"));
  await page.click('button:has-text("Create account")');
  step("empty submit: required messages", await has("text=Customer is required") && await has("text=Vehicle is required") && await has("text=Finance amount is required") && await has("text=Interest rate is required") && await has("text=Number of installments is required"), `n=${actual}`);

  // ---- fill, preview, pick
  await page.fill('input[placeholder="Search by name, customer no or mobile"]', "Ravi");
  await page.click('li[role="option"]:has-text("Ravi Kumar")');
  step("customer chosen", await has("text=Ravi Kumar"));
  await page.click('input[placeholder="Search by registration, make or model"]');
  step("picker offers a free unowned vehicle", await has('li[role="option"]:has-text("AP39AB1111")'));
  step("picker hides another customer's vehicle", await has('li[role="option"]:has-text("AP39AB2222")', 0));
  await page.click('li[role="option"]:has-text("AP39AB1111")');
  step("vehicle chosen", await has("text=Hero Splendor"));

  await page.fill('input[name="financeAmount"]', "100000");
  await page.fill('input[name="downPayment"]', "20000");
  await page.fill('input[name="interestRate"]', "12");
  await page.fill('input[name="installments"]', "12");
  step("flat preview: installment", await has("dd:has-text('₹9,333.33')"));
  step("flat preview: total payable", await has("dd:has-text('₹1,12,000.00')"));
  step("flat preview explains calculation + effective rate", await has("text=equal to about"));
  await page.selectOption('select[name="interestMethod"]', "reducing_balance");
  step("reducing preview: EMI", await has("dd:has-text('₹8,884.88')"));
  await page.selectOption('select[name="interestMethod"]', "flat");
  await page.fill('input[name="installments"]', "400");
  await page.click('button:has-text("Create account")');
  step("installments over the limit rejected", await has("text=At most 360 installments"));
  await page.fill('input[name="installments"]', "12");
  await page.fill('input[name="interestRate"]', "99");
  step("rate over cap hides the preview", await has("text=Enter the finance amount"));
  await page.fill('input[name="interestRate"]', "12");
  await page.selectOption('select[name="paymentMode"]', "cheque");
  await page.click('button:has-text("Create account")');
  step("bank name required for cheque", await has("text=Bank name is required for this payment mode"));
  await page.fill('input[name="bankName"]', "State Bank of India");
  await page.fill('input[name="ifsc"]', "bad");
  await page.click('button:has-text("Create account")');
  step("ifsc validated", await has("text=IFSC must look like"));
  await page.fill('input[name="ifsc"]', "sbin0001234");
  await page.screenshot({ path: `${S}/shot_f_form.png`, fullPage: true });
  await page.click('button:has-text("Create account")');
  await page.waitForURL(/\/finance\/accounts\/[0-9a-f-]{36}$/);

  // ---- profile while pending
  step("created: account number + pending badge", await has("text=Account FA000001") && await has("span.rounded:text-is('Pending')"));
  step("notice tells the user what to do", await has("p[role='status']:has-text('Review the schedule, then activate it')"));
  step("12 schedule rows", await has("section:has-text('Installment schedule') tbody tr", 12));
  step("figures: total payable and outstanding (nothing received yet)", await has("p.font-semibold:text-is('₹1,12,000.00')", 2));
  step("edit terms offered while pending", await has('button:has-text("Edit terms")'));
  await page.click('button:has-text("Edit terms")');
  await page.waitForURL(/\/edit$/);
  step("edit form is prefilled", (await page.inputValue('input[name="financeAmount"]')) === "100000.00" && (await page.inputValue('input[name="interestRate"]')) === "12");
  await page.fill('input[name="installments"]', "6");
  await page.click('button:has-text("Save changes")');
  await page.waitForURL(/\/finance\/accounts\/[0-9a-f-]{36}$/);
  step("edit regenerates schedule", await has("section:has-text('Installment schedule') tbody tr", 6));

  // ---- activate
  await page.click('button:has-text("Activate account")');
  step("activation asks for confirmation", await has("text=Activating locks the amounts"));
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("account is active and terms locked", await has("span.rounded:text-is('Active')") && await has("text=Locked. These cannot be changed"));
  step("edit terms gone after activation", await has('button:has-text("Edit terms")', 0));
  step("status history shows the change", await has("li:has-text('Pending → Active')"));
  await page.screenshot({ path: `${S}/shot_f_profile.png`, fullPage: true });

  // ---- payment details edit + reveal
  await page.click('button:has-text("Edit payment details")');
  await page.fill('div[role="dialog"] input >> nth=2', "1234 5678 9012");
  await page.click('div[role="dialog"] button:has-text("Save changes")');
  step("payment details saved, masked", await has("text=XXXX9012"));
  step("full number is not on the page", await has("text=123456789012", 0));
  await page.click('button:has-text("Show")');
  step("reveal shows the full number", await has("text=123456789012"));
  await page.click('button:has-text("Hide")');
  step("hide masks it again", await has("text=123456789012", 0));

  // ---- workflow with reason
  await page.click('button:has-text("Mark as defaulted")');
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("reason is required", await has("text=A reason is required"));
  await page.fill('div[role="dialog"] textarea', "Three EMIs missed");
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("defaulted", await has("span.rounded:text-is('Defaulted')") && await has("li:has-text('Three EMIs missed')"));
  step("close is offered but unpaid installments block it", await has('button:has-text("Close account")'));
  await page.click('button:has-text("Close account")');
  await page.click('div[role="dialog"] button:has-text("Confirm")');
  step("closing with unpaid installments is refused", await has("text=Every installment must be paid"));
  await page.click('div[role="dialog"] button:has-text("Cancel")');

  // ---- list
  await page.goto(BASE + "/finance/accounts");
  step("list shows the account", await has("tbody tr:has-text('FA000001')"));
  step("status chip for defaulted", await has("button:has-text('1 defaulted')"));
  await page.click("button:has-text('1 defaulted')");
  step("chip filters the list", await has("tbody tr", 1));
  await page.click("button:has-text('1 defaulted')");
  await page.fill('input[aria-label="Search finance accounts"]', "nobody");
  step("no-match state", await has("text=No matching accounts"));
  await page.fill('input[aria-label="Search finance accounts"]', "Ravi");
  step("search by customer", await has("tbody tr:has-text('Ravi Kumar')"));
  step("amounts use Indian grouping", await has("td:has-text('₹1,00,000.00')"));

  // ---- profile links
  await page.goto(BASE + `/customers/${cust1}`);
  step("customer profile lists the account", await has("section:has-text('Finance history') a:has-text('FA000001')"));
  step("vehicle profile lists the account", await (async () => { await page.goto(BASE + `/vehicles/${vFree}`); return has("section:has-text('Finance history') a:has-text('FA000001')"); })());
  await page.goto(BASE + `/customers/${cust2}`);
  await page.click("a:has-text('New finance account')");
  await page.waitForURL(/\/finance\/accounts\/new\?customerId=/);
  step("new account from customer is prefilled", await has("text=Lakshmi Devi"));
  step("financed vehicle not offered again", await (async () => { await page.goto(BASE + `/finance/accounts/new?customerId=${cust1}`); await page.click('input[placeholder="Search by registration, make or model"]'); return has('li[role="option"]:has-text("AP39AB1111")', 0); })());
  await page.goto(BASE + "/finance/recovery");
  step("seizing module is now a real page", await has("text=from notice to settlement"));

  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
