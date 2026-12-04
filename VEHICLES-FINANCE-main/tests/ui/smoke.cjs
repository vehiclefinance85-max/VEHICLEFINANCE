const { chromium } = require("playwright");
const S = process.env.VFE_TMP || "/tmp/vfe-tests"; require("fs").mkdirSync(S, { recursive: true });
const BASE = "http://localhost:5173";
const AADHAAR = "678901234560";
const results = [];
const step = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : " :: " + extra}`); };

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const problems = [];
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    // Google Fonts is unreachable from this sandbox; the sign-in page gets one 401 from /auth/me; the duplicate-ID step deliberately causes a 409.
    if (t.includes("ERR_TUNNEL_CONNECTION_FAILED") || t.includes("status of 401") || t.includes("status of 409")) return;
    problems.push("console: " + t);
  });

  let actual = 0;
  const has = async (sel, n = 1, timeout = 4000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { actual = await page.locator(sel).count(); if (actual === n) return true; await page.waitForTimeout(100); }
    return false;
  };

  // ---- first login with a forced password change
  await page.goto(BASE + "/login");
  await page.fill('input[name="username"]', "admin");
  await page.fill('input[name="password"]', "wrong-password");
  await page.click('button:has-text("Sign in")');
  step("wrong password shows a clear message", await has("text=Incorrect username or password"));
  await page.fill('input[name="password"]', "ChangeMe#12345");
  await page.click('button:has-text("Sign in")');
  await page.waitForURL("**/account/password");
  step("forced password change screen after first login", await has("text=requires you to set a new password"));
  await page.goto(BASE + "/customers");
  await page.waitForURL("**/account/password");
  step("other pages are blocked until the password is changed", true);
  await page.fill('input[name="currentPassword"]', "ChangeMe#12345");
  await page.fill('input[name="newPassword"]', "weakpass");
  await page.fill('input[name="confirmPassword"]', "weakpass");
  await page.click('button:has-text("Update password")');
  step("weak password rejected inline", await has("text=Include an uppercase letter") || await has("text=Use at least 10 characters"));
  await page.fill('input[name="newPassword"]', "BrandNew#2026x");
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026y");
  await page.click('button:has-text("Update password")');
  step("mismatched confirmation rejected", await has("text=Passwords do not match"));
  await page.fill('input[name="confirmPassword"]', "BrandNew#2026x");
  await page.click('button:has-text("Update password")');
  await page.waitForURL("**/dashboard");
  step("password changed, lands on dashboard", true);

  // ---- customers
  await page.goto(BASE + "/customers");
  step("customers page shows empty state", await has("text=No customers yet"));
  await page.screenshot({ path: `${S}/shot_list_empty.png` });

  await page.click('button:has-text("New customer") >> nth=0');
  await page.waitForURL("**/customers/new");
  await page.click('button:has-text("Register customer")');
  step("empty submit says 'required'", await has("text=Party name is required") && await has("text=Village / town is required") && await has("text=District is required"), `count=${actual}`);
  await page.screenshot({ path: `${S}/shot_form_errors.png`, fullPage: true });

  await page.fill('input[name="partyName"]', "Ravi Kumar");
  await page.fill('input[name="relationName"]', "Venkat Rao");
  await page.fill('input[name="dob"]', "1990-05-20");
  await page.fill('input[name="villageTown"]', "Narava");
  await page.fill('input[name="district"]', "Visakhapatnam");
  await page.selectOption('select[name="state"]', "Andhra Pradesh");
  await page.fill('input[name="pinCode"]', "530027");
  await page.fill('input[name="mobile"]', "98765 43210");
  step("age shown beside date of birth", await has("text=/Age: \\d+ years/"));
  await page.fill('input[name="aadhaar"]', "6789 0123 4561");
  await page.click('button:has-text("Register customer")');
  step("bad aadhaar checksum is rejected inline", await has("text=not a valid Aadhaar"));
  await page.fill('input[name="aadhaar"]', AADHAAR);
  await page.fill('input[name="pan"]', "abcde1234f");
  await page.click('button:has-text("Register customer")');
  await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  step("registered and redirected to profile", await has("text=Customer registered."));
  step("aadhaar shown masked", await has("text=XXXX XXXX 4560"), `count=${actual}`);
  step("full aadhaar not anywhere in the page", !(await page.content()).includes(AADHAAR));

  await page.click('button:has-text("Show") >> nth=0');
  step("reveal shows full aadhaar in groups", await has("text=6789 0123 4560"));
  await page.screenshot({ path: `${S}/shot_profile_revealed.png`, fullPage: true });
  await page.click('button:has-text("Hide")');
  step("hide restores the mask", await has("text=XXXX XXXX 4560") && await has("text=6789 0123 4560", 0), `count=${actual}`);

  await page.click('button:has-text("Add guarantor")');
  await page.fill('input[name="name"]', "Suresh Babu");
  await page.fill('input[name="relationship"]', "Brother");
  await page.fill('input[name="mobile"]', "9876501234");
  await page.selectOption('select[name="idType"]', "pan");
  await page.click('button:has-text("Add guarantor") >> nth=-1');
  step("guarantor form demands the id number", await has("text=Enter the ID number"));
  await page.fill('input[name="idNumber"]', "PQRST5678U");
  await page.click('button:has-text("Add guarantor") >> nth=-1');
  step("guarantor added with masked id", await has("text=Guarantor added.") && await has("text=XXXXXX678U"));
  await page.screenshot({ path: `${S}/shot_profile_guarantor.png`, fullPage: true });

  // duplicate
  await page.goto(BASE + "/customers/new");
  await page.fill('input[name="partyName"]', "Dup Person");
  await page.fill('input[name="villageTown"]', "Narava");
  await page.fill('input[name="district"]', "Visakhapatnam");
  await page.selectOption('select[name="state"]', "Andhra Pradesh");
  await page.fill('input[name="pinCode"]', "530027");
  await page.fill('input[name="mobile"]', "9000000001");
  await page.fill('input[name="aadhaar"]', AADHAAR);
  await page.click('button:has-text("Register customer")');
  step("duplicate aadhaar error shown beside the field", await has("text=A customer with this Aadhaar number is already registered"));
  step("duplicate message does not name the existing customer", await has("text=Ravi", 0));
  await page.screenshot({ path: `${S}/shot_duplicate.png`, fullPage: true });

  // list / search / edit
  await page.goto(BASE + "/customers");
  step("list shows the new customer", await has("text=C000001"));
  await page.fill('input[type="search"]', AADHAAR);
  step("exact aadhaar search finds the customer", await has("tbody tr:has-text('Ravi Kumar')"));
  await page.fill('input[type="search"]', "zzzz-nothing");
  step("no-match empty state", await has("text=No matching customers"));
  await page.fill('input[type="search"]', "");
  await has("tbody tr:has-text('Ravi Kumar')");
  await page.screenshot({ path: `${S}/shot_list.png` });
  await page.click('button[aria-label="Edit Ravi Kumar"]');
  await page.waitForURL(/\/edit$/);
  step("edit form hints at the stored id without exposing it", await has("text=/On file: XXXX XXXX 4560/"));
  await page.fill('input[name="occupation"]', "Trader");
  await page.click('button:has-text("Save changes")');
  step("edit saved without re-entering ids", await has("text=Customer updated.") && await has("text=XXXX XXXX 4560"), `count=${actual}`);

  // sidebar and tablet
  step("sidebar marks Customer Management active", await has("aside a.bg-white\\/10:has-text('Customer Management')"));
  await page.setViewportSize({ width: 820, height: 1000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${S}/shot_tablet.png`, fullPage: true });
  step("no horizontal page scroll at tablet width", (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) === false);

  // sign out
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.click('button[aria-haspopup="menu"]');
  await page.click('button[role="menuitem"]:has-text("Sign out")');
  await page.waitForURL("**/login");
  await page.goto(BASE + "/customers");
  await page.waitForURL("**/login");
  step("signed out users are sent to login", true);

  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 3).join(" ")); process.exit(1); });
