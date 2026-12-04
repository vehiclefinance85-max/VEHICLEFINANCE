import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { csvValue, formatCell, type ReportColumn, type ReportResult } from "@vfe/shared";
import { csvCell } from "../../http/csv.js";

const headerLines = (r: ReportResult, withCompany = true): string[] => [
  ...(withCompany && r.companyName ? [r.companyName] : []),
  `Branch: ${r.branchLabel}`,
  ...(r.from && r.to ? [`Period: ${formatCell(r.from, "date")} to ${formatCell(r.to, "date")}`] : r.to ? [`As on: ${formatCell(r.to, "date")}`] : []),
  ...r.filtersText,
];
const istStamp = (iso: string): string => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
export const fileBase = (r: ReportResult): string => `${r.slug}-${(r.to ?? r.generatedAt).slice(0, 10)}`;

export function toCsv(r: ReportResult): string {
  const lines: string[] = [[r.title, ...headerLines(r)].map((x) => csvCell(x)).join(","), ""];
  lines.push(r.columns.map((c) => csvCell(c.label)).join(","));
  for (const row of r.rows) lines.push(r.columns.map((c) => csvCell(csvValue(row[c.key] ?? null, c.type))).join(","));
  if (r.totals) lines.push(r.columns.map((c, i) => csvCell(i === 0 ? "Total" : c.key in r.totals! ? csvValue(r.totals![c.key]!, c.type) : "")).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

const INR_FMT = "[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00";

export async function toXlsx(r: ReportResult): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Vehicle Finance ERP";
  wb.created = new Date(r.generatedAt);
  const ws = wb.addWorksheet(r.title.slice(0, 31), { views: [{ state: "frozen", ySplit: 0 }] });
  const lines = [r.title, ...headerLines(r), `Generated ${istStamp(r.generatedAt)}`, ""];
  lines.forEach((text, i) => {
    const row = ws.getRow(i + 1);
    row.getCell(1).value = text;
    if (i === 0) row.getCell(1).font = { bold: true, size: 14 };
  });
  const headRow = lines.length + 1;
  const head = ws.getRow(headRow);
  r.columns.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.label;
    cell.font = { bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
    cell.border = { bottom: { style: "thin" } };
    cell.alignment = { vertical: "middle", horizontal: c.type === "money" || c.type === "int" || c.type === "percent" ? "right" : "left", wrapText: true };
  });
  ws.views = [{ state: "frozen", ySplit: headRow }];
  const put = (rowNo: number, key: string, c: ReportColumn, v: string | number | null, i: number): void => {
    const cell = ws.getRow(rowNo).getCell(i + 1);
    if (v === null || v === undefined || v === "") return;
    if (c.type === "money") { cell.value = Number(csvValue(v, "money")); cell.numFmt = INR_FMT; }
    else if (c.type === "int") cell.value = Number(v);
    else if (c.type === "percent") { cell.value = Number(v) / 100; cell.numFmt = "0.00%"; }
    else if (c.type === "date" && /^\d{4}-\d{2}-\d{2}/.test(String(v))) { cell.value = new Date(`${String(v).slice(0, 10)}T00:00:00Z`); cell.numFmt = "dd-mm-yyyy"; }
    else cell.value = formatCell(v, c.type); // text (strings are never treated as formulas by exceljs)
    void key;
  };
  r.rows.forEach((row, ri) => r.columns.forEach((c, ci) => put(headRow + 1 + ri, c.key, c, row[c.key] ?? null, ci)));
  if (r.totals) {
    const tr = headRow + 1 + r.rows.length;
    ws.getRow(tr).getCell(1).value = "Total";
    r.columns.forEach((c, ci) => { if (c.key in r.totals!) put(tr, c.key, c, r.totals![c.key]!, ci); });
    ws.getRow(tr).font = { bold: true };
    ws.getRow(tr).eachCell((cell) => { cell.border = { top: { style: "thin" } }; });
  }
  r.columns.forEach((c, i) => {
    const longest = Math.max(c.label.length, ...r.rows.slice(0, 200).map((row) => formatCell(row[c.key] ?? null, c.type, false).length));
    ws.getColumn(i + 1).width = Math.min(Math.max(longest + 2, 8), 40);
  });
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, printTitlesRow: `${headRow}:${headRow}` };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Server-side PDF in the standard Times font (no rupee glyph, so amounts are plain numbers and the heading says Rs.). */
export function toPdf(r: ReportResult): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 30, bufferPages: true, info: { Title: r.title, Author: "Vehicle Finance ERP" } });
    const chunks: Buffer[] = [];
    doc.on("data", (d: Buffer) => chunks.push(d));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 30, width = doc.page.width - 60, bottom = doc.page.height - 40;
    const size = r.columns.length > 12 ? 6.5 : r.columns.length > 8 ? 7.5 : 8.5;
    const pad = 3;
    const sample = r.rows.slice(0, 100);
    const weights = r.columns.map((c) => {
      const longest = Math.max(...sample.map((row) => formatCell(row[c.key] ?? null, c.type, false).length), 0);
      const base = c.type === "money" ? 11 : c.type === "date" || c.type === "month" ? 9.5 : c.type === "int" ? 5 : c.type === "percent" ? 6 : Math.min(Math.max(longest, 8), 26);
      return Math.max(base, Math.min(c.label.length * 0.55, 12));
    });
    const sum = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / sum) * width);
    const xs = widths.reduce<number[]>((acc, w, i) => (acc.push(i === 0 ? left : acc[i - 1]! + widths[i - 1]!), acc), []);
    const alignOf = (c: ReportColumn): "left" | "right" => (c.type === "money" || c.type === "int" || c.type === "percent" ? "right" : "left");

    const rowHeight = (cells: string[], bold: boolean): number => {
      doc.font(bold ? "Times-Bold" : "Times-Roman").fontSize(size);
      return Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: widths[i]! - pad * 2 })), size) + pad * 2;
    };
    const drawRow = (y: number, cells: string[], bold: boolean, fill?: string): number => {
      const h = rowHeight(cells, bold);
      if (fill) doc.save().rect(left, y, width, h).fill(fill).restore();
      doc.font(bold ? "Times-Bold" : "Times-Roman").fontSize(size).fillColor("black");
      cells.forEach((t, i) => doc.text(t, xs[i]! + pad, y + pad, { width: widths[i]! - pad * 2, align: alignOf(r.columns[i]!), lineBreak: true }));
      doc.save().lineWidth(0.4).strokeColor("#888888").moveTo(left, y + h).lineTo(left + width, y + h).stroke().restore();
      return h;
    };
    const headCells = r.columns.map((c) => c.label);
    const drawHeading = (): number => {
      let y = 30;
      if (r.companyName) { doc.font("Times-Bold").fontSize(10).fillColor("black").text(r.companyName.toUpperCase(), left, y, { width }); y = doc.y + 2; }
      doc.font("Times-Bold").fontSize(14).fillColor("black").text(r.title, left, y, { width });
      y = doc.y + 2;
      doc.font("Times-Roman").fontSize(8.5).text(headerLines(r, false).concat("Amounts in Rs.").join("    "), left, y, { width });
      return doc.y + 8;
    };
    const drawHead = (y: number): number => y + drawRow(y, headCells, true, "#E5E7EB");

    let y = drawHead(drawHeading());
    for (const row of r.rows) {
      const cells = r.columns.map((c) => formatCell(row[c.key] ?? null, c.type, false));
      if (y + rowHeight(cells, false) > bottom) { doc.addPage(); y = drawHead(30); }
      y += drawRow(y, cells, false);
    }
    if (r.totals) {
      const cells = r.columns.map((c, i) => (i === 0 ? "Total" : c.key in r.totals! ? formatCell(r.totals![c.key]!, c.type, false) : ""));
      if (y + rowHeight(cells, true) > bottom) { doc.addPage(); y = drawHead(30); }
      y += drawRow(y, cells, true);
    }
    if (r.rows.length === 0) doc.font("Times-Italic").fontSize(9).text("No records for these filters.", left, y + 6);
    if (r.note) { doc.font("Times-Italic").fontSize(7.5).text(r.note, left, doc.y + 8, { width }); }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.font("Times-Roman").fontSize(7.5).fillColor("#444444");
      doc.text(`Generated ${istStamp(r.generatedAt)}`, left, doc.page.height - 26, { width: width / 2, align: "left", lineBreak: false });
      doc.text(`Page ${i + 1} of ${range.count}`, left + width / 2, doc.page.height - 26, { width: width / 2, align: "right", lineBreak: false });
    }
    doc.end();
  });
}
