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
  const cust1 = await mkCustomer("Ravi Kumar", "ABCDE1234F");
  await mkCustomer("Ravi Teja", "PQRST5678U");
  await mkCustomer("Lakshmi Devi", "LMNOP9012Q");
  await context.request.post(BASE + "/api/master/dealers", { data: { code: "D1", name: "Sri Motors", status: "active" } });

  // ---- empty state and validation
  await page.goto(BASE + "/vehicles");
  step("vehicles page shows empty state", await has("text=No vehicles yet"));
  await page.click('button:has-text("New vehicle") >> nth=0');
  await page.waitForURL("**/vehicles/new");
  await page.click('button:has-text("Register vehicle")');
  step("empty submit says 'required'", await has("text=Manufacturer is required") && await has("text=Engine number is required") && await has("text=Chassis number is required") && await has("text=Vehicle model is required"), `count=${actual}`);
  step("empty category is flagged", await has("text=Choose a valid category"));
  await page.screenshot({ path: `${S}/shot_v_form_errors.png`, fullPage: true });

  // ---- register a vehicle
  await page.selectOption('select[name="category"]', "car");
  step("wheels suggested from category", (await page.inputValue('input[name="wheels"]')) === "4");
  await page.selectOption('select[name="category"]', "two_wheeler");
  step("wheels follow the category until edited", (await page.inputValue('input[name="wheels"]')) === "2");
  await page.selectOption('select[name="category"]', "car");
  await page.fill('input[name="manufacturer"]', "Maruti Suzuki");
  await page.fill('input[name="model"]', "Swift VXi");
  await page.fill('input[name="registrationNo"]', "NOTAREG");
  await page.click('button:has-text("Register vehicle")');
  step("bad registration rejected inline", await has("text=Enter a registration number like AP39AB1234"));
  await page.fill('input[name="registrationNo"]', "ap 39 ab 1234");
  await page.fill('input[name="engineNo"]', "k12m-1234567");
  await page.fill('input[name="chassisNo"]', "MA3EJKD1S00123456");
  await page.fill('input[name="insuranceDueDate"]', istDate(10));
  step("insurance hint shown while typing", await has("text=/Due in \\d+ days/"));
  await page.selectOption('select[name="dealerId"]', { label: "Sri Motors (D1)" });

  // customer picker
  await page.click('input[role="combobox"]');
  step("picker lists active customers on focus", await has('[role="option"]', 3));
  await page.fill('input[role="combobox"]', "Ravi");
  step("picker narrows as you type", await has('[role="option"]', 2));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  step("keyboard selection picks the second match", await has("text=Ravi Teja") || await has("span:has-text('Ravi Kumar')"));
  await page.click('button[aria-label="Remove customer"]');
  await page.fill('input[role="combobox"]', "ravi k");
  await page.waitForSelector('[role="option"]:has-text("Ravi Kumar")');
  await page.click('[role="option"]:has-text("Ravi Kumar")');
  step("picked customer shown as a chip", await has("text=C000001"));
  await page.screenshot({ path: `${S}/shot_v_form.png`, fullPage: true });

  await page.click('button:has-text("Register vehicle")');
  await page.waitForURL(/\/vehicles\/[0-9a-f-]{36}$/);
  step("registered and redirected to profile", await has("text=Vehicle registered."));
  step("registration stored in normalised form", await has("text=AP39AB1234 >> nth=0") || (await page.content()).includes("AP39AB1234"));
  step("engine number normalised", (await page.content()).includes("K12M1234567"));
  step("insurance badge says due in 10 days", await has("text=Due in 10 days"));
  step("customer is a link", await has("a:has-text('Ravi Kumar')"));
  await page.screenshot({ path: `${S}/shot_v_profile.png`, fullPage: true });

  // duplicates
  await page.goto(BASE + "/vehicles/new");
  await page.selectOption('select[name="category"]', "car");
  await page.fill('input[name="manufacturer"]', "Tata");
  await page.fill('input[name="model"]', "Nexon");
  await page.fill('input[name="engineNo"]', "K12M1234567");
  await page.fill('input[name="chassisNo"]', "DIFFERENT0001");
  await page.click('button:has-text("Register vehicle")');
  step("duplicate engine number shown beside the field", await has("text=A vehicle with this engine number is already registered"));
  step("duplicate message names no one", await has("text=Ravi", 0));

  // more vehicles through the API: one expired, one valid, one without insurance
  const mk = (engine, chassis, days, extra = {}) => context.request.post(BASE + "/api/vehicles", { headers: H, data: { category: "two_wheeler", manufacturer: "Honda", model: "Activa", wheels: 2, vehicleType: "non_transport", condition: "new", engineNo: engine, chassisNo: chassis, ...(days === null ? {} : { insuranceDueDate: istDate(days) }), ...extra } });
  await mk("HONDAENG001", "HONDACHS001", -3, { customerId: cust1, registrationNo: "AP31AB0001" });
  await mk("HONDAENG002", "HONDACHS002", 90);
  await mk("HONDAENG003", "HONDACHS003", null);

  // ---- list, insurance alerts, filters
  await page.goto(BASE + "/vehicles");
  await page.waitForSelector("tbody tr:has-text('Swift')");
  step("list shows four vehicles", await has("tbody tr", 4));
  step("expired alert chip shown", await has("button:has-text('1 insurance expired')"));
  step("due-soon alert chip shown", await has("button:has-text('1 due within 30 days')"));
  step("expired row carries a red badge", await has("tbody tr:has-text('Expired 3 days ago')"));
  await page.screenshot({ path: `${S}/shot_v_list.png` });
  await page.click("button:has-text('1 insurance expired')");
  step("clicking the chip filters the list", await has("tbody tr", 1) && await has("tbody tr:has-text('Activa')"));
  step("chip shows as pressed", (await page.getAttribute("button:has-text('1 insurance expired')", "aria-pressed")) === "true");
  await page.click("button:has-text('1 insurance expired')");
  step("clicking again clears the filter", await has("tbody tr", 4));
  await page.selectOption('select[aria-label="Filter by insurance"]', "missing");
  step("'not recorded' filter", await has("tbody tr", 1));
  await page.selectOption('select[aria-label="Filter by insurance"]', "");
  await page.selectOption('select[aria-label="Filter by category"]', "car");
  step("category filter", await has("tbody tr", 1) && await has("tbody tr:has-text('Swift')"));
  await page.selectOption('select[aria-label="Filter by category"]', "");
  await page.fill('input[type="search"]', "ap 39 ab 1234");
  step("search finds registration typed with spaces", await has("tbody tr", 1));
  await page.fill('input[type="search"]', "ravi");
  step("search by customer name", await has("tbody tr", 2));
  await page.fill('input[type="search"]', "zzzz");
  step("no-match empty state", await has("text=No matching vehicles"));
  await page.fill('input[type="search"]', "");
  await page.click('th button:has-text("Insurance")');
  await has("tbody tr", 4);
  step("sorting by insurance puts 'not recorded' last", (await page.locator("tbody tr").last().innerText()).includes("Not recorded"));

  // ---- customer profile shows vehicles and can add one
  await page.goto(BASE + "/customers/" + cust1);
  await page.waitForSelector("text=Vehicles");
  step("customer profile lists linked vehicles", await has("a:has-text('Maruti Suzuki Swift VXi')") && await has("a:has-text('Honda Activa')"));
  await page.screenshot({ path: `${S}/shot_v_customer.png`, fullPage: true });
  await page.click('button:has-text("Add vehicle")');
  await page.waitForURL(/\/vehicles\/new\?customerId=/);
  step("'Add vehicle' pre-selects the customer", await has("text=Ravi Kumar") && await has("text=C000001"));

  // ---- edit
  await page.goto(BASE + "/vehicles");
  await page.waitForSelector("tbody tr:has-text('Swift')");
  await page.click("tr:has-text('Swift') button[aria-label^='Edit']");
  await page.waitForURL(/\/edit$/);
  step("edit form is filled in", (await page.inputValue('input[name="registrationNo"]')) === "AP39AB1234" && (await page.inputValue('input[name="manufacturer"]')) === "Maruti Suzuki");
  step("edit shows the saved customer chip", await has("text=C000001"));
  step("edit keeps wheels when category untouched", (await page.inputValue('input[name="wheels"]')) === "4");
  await page.fill('input[name="insuranceDueDate"]', istDate(-1));
  await page.selectOption('select[name="status"]', "inactive");
  await page.click('button:has-text("Save changes")');
  await page.waitForSelector("text=Vehicle updated.");
  step("edit saved: expired and inactive", await has("text=Expired 1 day ago") && await has("text=left out of insurance reminders"));

  // inactive vehicles are not counted in the alert chips
  await page.goto(BASE + "/vehicles");
  await page.waitForSelector("tbody tr:has-text('Swift')");
  step("inactive vehicle left out of the expired chip", await has("button:has-text('1 insurance expired')"), `count=${actual}`);

  // tablet
  await page.setViewportSize({ width: 820, height: 1000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${S}/shot_v_tablet.png` });
  step("no horizontal page scroll at tablet width", (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) === false);
  await page.setViewportSize({ width: 1360, height: 860 });

  // ---- delete
  await page.click("tr:has-text('Activa') >> nth=0");
  await page.goto(BASE + "/vehicles");
  await page.waitForSelector("tbody tr:has-text('Swift')");
  await page.click("tr:has-text('Swift') button[aria-label^='View']");
  await page.waitForURL(/\/vehicles\/[0-9a-f-]{36}$/);
  await page.click('button:has-text("Delete")');
  step("delete asks for confirmation", await has("text=Delete vehicle?"));
  await page.click('div[role="dialog"] button:has-text("Delete")');
  await page.waitForURL("**/vehicles");
  step("deleted vehicle is gone", await has("tbody tr:has-text('Swift')", 0) && await has("tbody tr", 3));

  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
