import PDFDocument from "pdfkit";
import { formatRupees, type LetterSnapshot, type LetterType } from "@vfe/shared";

const rs = (p: number): string => `Rs. ${formatRupees(p)}`;
const ddmmyyyy = (iso: string): string => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const FREQ: Record<string, string> = { monthly: "monthly", fortnightly: "fortnightly", weekly: "weekly" };

export const LETTER_TITLES: Record<LetterType, string> = {
  demand_notice: "DEMAND NOTICE",
  repossession_notice: "NOTICE OF REPOSSESSION",
  noc: "NO OBJECTION CERTIFICATE",
};

/** The letter is drawn only from the stored snapshot, so a re-download is word for word what was issued. Standard Times font, black only. */
export function renderLetter(type: LetterType, letterNo: string, letterDate: string, s: LetterSnapshot): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 60, info: { Title: `${LETTER_TITLES[type]} ${letterNo}`, Author: s.company.name || "Vehicle Finance ERP" } });
    const chunks: Buffer[] = [];
    doc.on("data", (d: Buffer) => chunks.push(d));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const W = doc.page.width - 120;
    const body = (t: string, opt: PDFKit.Mixins.TextOptions = {}): void => { doc.font("Times-Roman").fontSize(11.5).text(t, { width: W, align: "justify", lineGap: 2, ...opt }); };
    const bold = (t: string, opt: PDFKit.Mixins.TextOptions = {}): void => { doc.font("Times-Bold").fontSize(11.5).text(t, { width: W, ...opt }); };

    // Letterhead
    doc.font("Times-Bold").fontSize(15).text((s.company.name || s.branchName).toUpperCase(), { align: "center", width: W });
    const sub = [s.company.address, [s.company.phone && `Phone: ${s.company.phone}`, s.company.email && `Email: ${s.company.email}`].filter(Boolean).join("    ")].filter(Boolean);
    doc.font("Times-Roman").fontSize(10);
    for (const line of sub) doc.text(line, { align: "center", width: W });
    doc.text(`Branch: ${s.branchName}`, { align: "center", width: W });
    doc.moveDown(0.4).lineWidth(0.8).moveTo(60, doc.y).lineTo(60 + W, doc.y).stroke().moveDown(0.8);

    doc.font("Times-Roman").fontSize(11.5);
    const y = doc.y;
    doc.text(`Ref. No.: ${letterNo}`, 60, y, { width: W / 2 });
    doc.text(`Date: ${ddmmyyyy(letterDate)}`, 60 + W / 2, y, { width: W / 2, align: "right" });
    doc.moveDown(1.2);

    bold("To,");
    body(s.customer.name);
    if (s.customer.relationName) body(s.customer.relationName);
    body(s.customer.address);
    body(`Mobile: ${s.customer.mobile}`);
    doc.moveDown(0.8);

    doc.font("Times-Bold").fontSize(12.5).text(LETTER_TITLES[type], { align: "center", underline: true, width: W });
    doc.moveDown(0.6);
    const v = `${s.vehicle.label}${s.vehicle.registrationNo ? ` bearing registration number ${s.vehicle.registrationNo}` : ""} (Engine No. ${s.vehicle.engineNo}, Chassis No. ${s.vehicle.chassisNo})`;
    bold(`Sub: Finance account ${s.account.accountNo} dated ${ddmmyyyy(s.account.financeDate)} - ${s.vehicle.label}`);
    doc.moveDown(0.6);
    body("Dear Sir / Madam,");
    doc.moveDown(0.4);

    if (type === "demand_notice") {
      body(`Our records show that you availed a hire-purchase finance of ${rs(s.account.financeAmount)} against the above account for the vehicle ${v}, repayable in ${FREQ[s.account.frequency] ?? s.account.frequency} installments of ${rs(s.account.emi)}.`);
      doc.moveDown(0.4);
      body(`As on the date of this letter, ${s.overdueCount} installment${s.overdueCount === 1 ? " is" : "s are"} overdue, amounting to ${rs(s.overdueAmount)}. The total amount outstanding on the account is ${rs(s.outstanding)}.`);
      doc.moveDown(0.5);
      const cols = [60, 130, 270, 400];
      doc.font("Times-Bold").fontSize(10.5);
      const hy = doc.y;
      doc.text("Installment", cols[0]!, hy).text("Due date", cols[1]!, hy).text("Amount pending", cols[2]!, hy, { width: 120, align: "right" });
      doc.moveDown(0.2).lineWidth(0.5).moveTo(60, doc.y).lineTo(60 + 340, doc.y).stroke();
      doc.font("Times-Roman");
      for (const o of s.overdue) {
        const ry = doc.y + 3;
        doc.text(`No. ${o.seq}`, cols[0]!, ry).text(ddmmyyyy(o.dueDate), cols[1]!, ry).text(rs(o.pending), cols[2]!, ry, { width: 120, align: "right" });
      }
      if (s.overdueCount > s.overdue.length) doc.text(`...and ${s.overdueCount - s.overdue.length} more overdue installments.`, cols[0]!, doc.y + 3);
      doc.moveDown(0.8);
      doc.x = 60;
      body(`You are requested to pay the overdue amount of ${rs(s.overdueAmount)} within seven (7) days of the date of this letter. Failure to do so may compel us to take action in accordance with the terms of the finance agreement, including taking possession of the vehicle, at your risk and cost.`);
      doc.moveDown(0.4);
      body("If you have already made the payment, please disregard this notice and bring the receipt to the branch for verification.");
    } else if (type === "repossession_notice") {
      body(`We refer to the above finance account (recovery case ${s.caseNo ?? "-"}) for the vehicle ${v}.`);
      doc.moveDown(0.4);
      body(`Despite earlier reminders, ${s.overdueCount} installment${s.overdueCount === 1 ? " remains" : "s remain"} unpaid, amounting to ${rs(s.overdueAmount)}. The total amount outstanding on the account is ${rs(s.outstanding)}.`);
      doc.moveDown(0.4);
      body(`This is to notify you that, unless the overdue amount of ${rs(s.overdueAmount)} is paid in full within seven (7) days of the date of this notice, we shall exercise our right under the finance agreement to take the vehicle into our possession. Costs incurred in doing so, and in keeping and selling the vehicle, will be recoverable from you.`);
      doc.moveDown(0.4);
      body("You may avoid this action by paying the overdue amount at the branch above, or by contacting the branch manager to discuss settlement.");
    } else {
      body(`This is to certify that the finance of ${rs(s.account.financeAmount)} availed against the above account for the vehicle ${v} has been repaid in full${s.closedDate ? ` and the account was closed on ${ddmmyyyy(s.closedDate)}` : ""}. Nothing is outstanding on the account as on the date of this certificate.`);
      doc.moveDown(0.4);
      body("We have no objection to the removal of the hypothecation recorded in our favour on the registration certificate of the vehicle, and the registered owner may approach the Registering Authority for the purpose. This certificate is issued at the request of the customer.");
    }

    doc.moveDown(1.4);
    body("Yours faithfully,", { align: "left" });
    doc.moveDown(2.2);
    bold(s.signatory);
    body(`For ${s.company.name || s.branchName}`, { align: "left" });
    doc.moveDown(0.6);
    doc.font("Times-Italic").fontSize(9).text("This letter was generated by the Vehicle Finance ERP and is recorded under the reference number above.", { width: W });
    doc.end();
  });
}
