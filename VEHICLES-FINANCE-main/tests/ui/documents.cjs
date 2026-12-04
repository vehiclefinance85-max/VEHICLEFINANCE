const { chromium } = require("playwright");
const fs = require("fs");
const S = process.env.VFE_TMP || "/tmp/vfe-tests"; fs.mkdirSync(S, { recursive: true });
const BASE = "http://localhost:5173";
const results = [];
const step = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : " :: " + extra}`); };
const istDate = (days) => new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, acceptDownloads: true });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.includes("ERR_TUNNEL_CONNECTION_FAILED") || /status of (401|403|409|400|415|404)/.test(t)) return;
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
  const post = async (path, data) => (await (await context.request.post(BASE + "/api" + path, { headers: H, data })).json());
  const cust = (await post("/customers", { partyType: "individual", partyName: "Ravi Kumar", villageTown: "Narava", district: "Visakhapatnam", state: "Andhra Pradesh", pinCode: "530027", mobile: "9876543210", pan: "ABCDE1234F" })).id;
  const veh = (await post("/vehicles", { category: "two_wheeler", manufacturer: "Hero", model: "Splendor", wheels: "2", vehicleType: "transport", condition: "new", engineNo: "ENGDOC0001", chassisNo: "CHASDOC0001", registrationNo: "AP39AB2222", customerId: cust })).id;
  const acc = (await post("/finance/accounts", { customerId: cust, vehicleId: veh, financeDate: istDate(-70), downPayment: "20000", financeAmount: "100000", interestRate: "12", interestMethod: "flat", frequency: "monthly", installments: "12", firstInstallmentDate: istDate(-40), paymentMode: "cash", chargesFinanced: false })).id;
  await context.request.post(BASE + `/api/finance/accounts/${acc}/status`, { headers: H, data: { to: "active" } });

  const pdf = `${S}/ui-a.pdf`; fs.writeFileSync(pdf, "%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n");
  const exe = `${S}/ui-fake.pdf`; fs.writeFileSync(exe, "MZ not really a pdf");
  const txt = `${S}/ui-note.txt`; fs.writeFileSync(txt, "hello");

  console.log("== navigation");
  await page.goto(BASE + "/transactions/documents");
  step("Documents page loads with its empty state", await some("text=No documents yet"));
  step("sidebar lists Documents and Letters under Transactions", await some("a[href='/transactions/documents']") && await some("a[href='/transactions/letters']"));

  console.log("== upload on a customer");
  await page.goto(BASE + `/customers/${cust}`);
  step("customer page has a Documents section", await some("h2:has-text('Documents')"));
  await page.click("button:has-text('Add document')");
  await page.click("button:has-text('Upload')");
  step("file required", await some("text=Choose a file"));
  await page.setInputFiles("[data-testid=doc-file]", txt);
  await page.click("button:has-text('Upload')");
  step("a text file is refused in the browser", await some("text=Only PDF, PNG and JPEG"));
  await page.setInputFiles("[data-testid=doc-file]", exe);
  await page.fill("[role=dialog] input[maxlength='120']", "Fake bill");
  await page.click("button:has-text('Upload')");
  step("server refuses a file whose contents are not a PDF", await some("[role=alert]:has-text('do not match')"));
  await page.setInputFiles("[data-testid=doc-file]", pdf);
  await page.fill("[role=dialog] input[maxlength='120']", "Electricity bill");
  await page.selectOption("[role=dialog] select", "address_proof");
  await page.click("button:has-text('Upload')");
  step("uploaded document is listed", await some("[data-testid=documents-customer] >> text=Electricity bill"));
  step("list shows category and file name", await some("[data-testid=documents-customer] >> text=Address proof") && await some("[data-testid=documents-customer] >> text=ui-a.pdf"));

  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("button[aria-label='Download Electricity bill']")]);
  const saved = `${S}/ui-downloaded.pdf`; await dl.saveAs(saved);
  step("download returns the same bytes", fs.readFileSync(saved).equals(fs.readFileSync(pdf)));

  await page.click("button:has-text('Add document')");
  await page.setInputFiles("[data-testid=doc-file]", pdf);
  await page.fill("[role=dialog] input[maxlength='120']", "Same again");
  await page.click("button:has-text('Upload')");
  step("the same file twice is refused", await some("[role=alert]:has-text('already attached')"));
  await page.click("button:has-text('Cancel')");

  console.log("== void");
  await page.click("button[aria-label='Void Electricity bill']");
  await page.click("button:has-text('Void document')");
  step("reason required to void", await some("text=Give a reason"));
  await page.fill("[role=dialog] input[maxlength='300']", "Wrong customer");
  await page.click("button:has-text('Void document')");
  step("voided document disappears from the list", await some("[data-testid=documents-customer] >> text=No documents attached"));
  await page.check("text=Show voided >> input");
  step("shown again, struck through, with the reason", await some("[data-testid=documents-customer] >> text=Voided: Wrong customer"));
  step("a voided document cannot be voided again (no button)", (await page.locator("button[aria-label='Void Electricity bill']").count()) === 0);

  console.log("== vehicle and account");
  await page.goto(BASE + `/vehicles/${veh}`);
  await page.click("button:has-text('Add document')");
  await page.setInputFiles("[data-testid=doc-file]", pdf);
  await page.fill("[role=dialog] input[maxlength='120']", "RC copy");
  await page.click("button:has-text('Upload')");
  step("document attached to a vehicle (same file, different record)", await some("[data-testid=documents-vehicle] >> text=RC copy"));
  step("vehicle default category is RC book", await some("[data-testid=documents-vehicle] >> text=RC book"));

  console.log("== register");
  await page.goto(BASE + "/transactions/documents");
  step("register lists the vehicle document and links to the record", await some("text=RC copy") && await some(`a[href='/vehicles/${veh}']`));
  step("voided hidden by default", (await page.locator("text=Electricity bill").count()) === 0);
  await page.check("text=Show voided >> input");
  step("voided shown on request", await some("text=Electricity bill"));
  await page.fill("input[aria-label='Search documents']", "zzz-no-match");
  step("search with no hits", await some("text=No matching documents"));
  await page.fill("input[aria-label='Search documents']", "");

  console.log("== letters");
  await page.goto(BASE + `/finance/accounts/${acc}`);
  step("account page has a Letters section", await some("[data-testid=letters-panel]"));
  await page.click("button:has-text('Issue letter')");
  step("demand notice is available (overdue)", await some("[data-testid=issue-letter] >> text=Demand notice"));
  step("NOC is greyed out with the reason", await some("text=Not available: The account is not closed"));
  step("repossession notice is greyed out with the reason", await some("text=Not available: The account has no open recovery case"));
  const [letterDl] = await Promise.all([page.waitForEvent("download"), page.click("button:has-text('Issue and download')")]);
  const lp = `${S}/ui-letter.pdf`; await letterDl.saveAs(lp);
  step("letter downloaded as a PDF named by its number", /^LTR-\d{6}\.pdf$/.test(letterDl.suggestedFilename()) && fs.readFileSync(lp).subarray(0, 5).toString() === "%PDF-");
  step("letter appears in the account's list", await some("[data-testid=letters-panel] >> text=Demand notice") && await some("[data-testid=letters-panel] >> text=LTR-000001"));

  await page.goto(BASE + "/transactions/letters");
  step("letters register lists it", await some("td:has-text('LTR-000001')") && await some("td:has-text('Ravi Kumar')"));
  await page.click("button:has-text('Issue letter')");
  await page.fill("[role=dialog] input[role=combobox], [role=dialog] input[placeholder*='Search']", "FA0");
  await page.click("[role=option]:has-text('Ravi Kumar')").catch(() => {});
  step("issuing from the register: pick an account, then the letter", await some("[data-testid=issue-letter]"));
  await page.click("button:has-text('Cancel')");
  await page.selectOption("select[aria-label='Filter by letter type']", "noc");
  step("filter by type", await some("text=No matching letters"));

  console.log("== repossession letter from a recovery case");
  const rc = await post("/recovery/cases", { accountId: acc, noticeDate: istDate(0), reason: "Three installments missed" });
  await page.goto(BASE + `/finance/recovery/${rc.id}`);
  step("recovery page has Documents and Letters", await some("h2:has-text('Documents')") && await some("[data-testid=letters-panel]"));
  await page.click("button:has-text('Issue letter')");
  step("repossession notice is now available", await some("[data-testid=issue-letter] >> text=Notice of repossession") && !(await some("text=Not available: The account has no open recovery case", 600)));
  await page.click("label:has-text('Notice of repossession')");
  const [d2] = await Promise.all([page.waitForEvent("download"), page.click("button:has-text('Issue and download')")]);
  step("repossession notice issued", /^LTR-000002\.pdf$/.test(d2.suggestedFilename()));

  step("no console errors or page errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r).length;
  console.log(`RESULT pass=${results.length - failed} fail=${failed}`);
})().catch((e) => { console.log("CRASH " + e.message); console.log("RESULT pass=0 fail=1"); process.exit(1); });
