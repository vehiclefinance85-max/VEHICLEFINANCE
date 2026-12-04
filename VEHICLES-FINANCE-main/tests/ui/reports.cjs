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
  await post("/master/book-numbers", { code: "B1", receiptFrom: "1", receiptTo: "40", status: "active" });
  const books = (await (await context.request.get(BASE + "/api/transactions/books", { headers: H })).json()).books;
  const rcp = async (amount, extra) => (await post("/transactions/receipts", { accountId: acc, receiptDate: istDate(0), amount, paymentMode: "cash", idempotencyKey: crypto.randomUUID(), ...extra }));
  await rcp("3000", { bookId: books[0].id, bookReceiptNo: "1" });
  await rcp("1000", { paymentMode: "cheque", instrumentNo: "CH7001", bankName: "SBI" });
  await rcp("500", { bookId: books[0].id, bookReceiptNo: "4" });
  await page.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++; setTimeout(() => window.dispatchEvent(new Event("afterprint")), 1500); }; });

  // ---- hub
  await page.goto(BASE + "/reports");
  step("hub lists all 16 reports", await has("main a[href^='/reports/'], main a[href^='/collections/'], main a[href^='/accounting/']", 16));
  step("hub groups reports", await has("main h2", 4));
  step("hub links existing pages", await some("a[href='/accounting/day-book']") && await some("a[href='/collections/due']"));
  await page.screenshot({ path: S + "/shot_reports_hub.png" });

  // ---- a report: collection details
  await page.click("a[href='/reports/collection-details']");
  await page.waitForURL("**/reports/collection-details");
  step("report page: heading and three rows", await has("h1:has-text('Collection Details')") && await has("tbody tr", 3));
  step("totals shown", (await page.locator("[data-testid=report-totals]").innerText()).includes("4,500.00"));
  step("money formatted in Indian grouping with rupee sign", await some("td:has-text('₹3,000.00')"));
  await page.screenshot({ path: S + "/shot_report_collection.png" });
  await page.selectOption("select[aria-label='Payment mode']", "cheque");
  step("mode filter narrows to the cheque", await has("tbody tr", 1) && (await page.locator("[data-testid=report-totals]").innerText()).includes("1,000.00"));
  await page.selectOption("select[aria-label='Payment mode']", "");
  await has("tbody tr", 3);
  await page.click("th button:has-text('Amount')");
  await page.waitForTimeout(500);
  step("sort ascending by amount", (await page.locator("tbody tr").first().innerText()).includes("500.00") && await has("th[aria-sort='ascending']"));
  await page.click("th button:has-text('Amount')");
  await page.waitForTimeout(500);
  step("sort descending by amount", (await page.locator("tbody tr").first().innerText()).includes("3,000.00"));
  await page.fill("input[aria-label='Search report']", "CH7001");
  step("search narrows the rows and totals", await has("tbody tr", 1) && (await page.locator("[data-testid=report-totals]").innerText()).includes("1,000.00"));
  await page.fill("input[aria-label='Search report']", "zzzz");
  step("no match shows an empty state", await some("text=No matching rows"));
  await page.fill("input[aria-label='Search report']", "");
  await has("tbody tr", 3);
  await page.fill("input[aria-label='From date']", istDate(3)); await page.waitForTimeout(600);
  step("from after to: server message shown, nothing crashes", await some("[role=alert]:has-text('after')"));
  await page.fill("input[aria-label='From date']", istDate(-30));
  step("valid period recovers", await has("tbody tr", 3) && await has("[role=alert]", 0));

  // ---- exports and print
  for (const [label, ext] of [["PDF", "pdf"], ["Excel", "xlsx"], ["CSV", "csv"]]) {
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click(`button:has-text('${label}')`)]);
    const file = S + "/ui_dl." + ext; await dl.saveAs(file);
    const head = require("fs").readFileSync(file).subarray(0, 4).toString("latin1");
    step(`${label} export downloads a real ${ext}`, dl.suggestedFilename().endsWith("." + ext) && (ext === "pdf" ? head === "%PDF" : ext === "xlsx" ? head.startsWith("PK") : head.includes("Collection") || require("fs").readFileSync(file, "utf8").includes("Receipt no.")));
  }
  await page.click("button:has-text('Print')");
  step("print builds a full document and invokes the browser print", await some("[data-testid=print-sheet]") && (await page.waitForFunction(() => window.__printed >= 1, null, { timeout: 4000 }).then(() => true, () => false)));
  step("print sheet is hidden on screen", (await page.evaluate(() => getComputedStyle(document.querySelector("[data-testid=print-sheet]")).display)) === "none");
  await page.waitForTimeout(2000);

  // ---- print layout, emulated
  await page.click("button:has-text('Print')");
  await page.waitForSelector("[data-testid=print-sheet]", { state: "attached" });
  await page.emulateMedia({ media: "print" });
  const printed = await page.evaluate(() => { const el = document.querySelector("[data-testid=print-sheet]"); const cs = el && getComputedStyle(el); return el ? { display: cs.display, font: cs.fontFamily, rows: el.querySelectorAll("tbody tr").length, total: el.querySelector("tfoot")?.innerText ?? "", nav: [...document.querySelectorAll("aside, header, nav")].some((e) => getComputedStyle(e).visibility !== "hidden" && e.offsetParent) } : null; });
  step("print layout: table of every row, Times, totals", !!printed && printed.display === "block" && printed.font.includes("Times") && printed.rows === 3 && printed.total.includes("4,500.00"), JSON.stringify(printed));
  await page.screenshot({ path: S + "/shot_report_print.png" });
  await page.emulateMedia({ media: "screen" });

  // ---- receipt book checklist
  await page.goto(BASE + "/reports/receipt-book-checklist");
  step("checklist summary: one book row", await has("tbody tr", 1) && await some("td:has-text('B1')"));
  await page.selectOption("select[aria-label='Receipt book']", { label: "B1" });
  step("choosing a book lists its leaves", await some("th button:has-text('Leaf no.')") && await has("tbody tr", 25));
  step("skipped leaves are called out", await some("td:text-is('Skipped')"));
  await page.screenshot({ path: S + "/shot_report_book.png" });

  // ---- other reports render
  for (const [slug, title, ok] of [["hp-register", "HP Register", "FA000001"], ["interest-calculations", "Interest Calculations", "Flat rate"], ["overdue-report", "Overdue Report", "FA000001"], ["pay-book", "Pay Book", null], ["monthly-transactions", "Monthly Transactions", "₹4,500.00"], ["branch-wise-report", "Branch-wise Report", me.user.branches[0].name], ["customer-details", "Customer Details", "Ravi Kumar"], ["vehicle-seizing-details", "Vehicle Seizing Details", null]]) {
    await page.goto(BASE + "/reports/" + slug);
    const loaded = await has(`h1:has-text('${title}')`) && await has("[role=alert]", 0);
    step(`${title}: loads`, loaded && (ok === null ? await some("text=Nothing to report") : await some(`td:has-text('${ok}')`)), slug);
  }
  await page.goto(BASE + "/reports/overdue-report");
  await page.selectOption("select[aria-label='Age of oldest due']", "1-30");
  step("overdue age bucket filter", await some("text=Nothing to report") || await has("tbody tr", 0));
  await page.goto(BASE + "/reports/not-a-report");
  step("unknown report: not found page", await some("h1:has-text('Report not found')"));
  step("no unexpected browser console or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  console.log(`RESULT pass=${results.filter(Boolean).length} fail=${results.filter((r) => !r).length}`);
})().catch((e) => { console.error("CRASH", e.message.split("\n").slice(0, 4).join(" ")); process.exit(1); });
