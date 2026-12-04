import { describe, expect, it } from "vitest";
import { applyView, csvValue, formatCell, totalsOf, type ReportColumn, type ReportRow } from "@vfe/shared";

const cols: ReportColumn[] = [
  { key: "no", label: "No", type: "text" },
  { key: "name", label: "Name", type: "text" },
  { key: "amt", label: "Amount", type: "money", total: true },
  { key: "n", label: "Count", type: "int", total: true },
  { key: "pct", label: "%", type: "percent" },
];
const rows: ReportRow[] = [
  { no: "FA10", name: "Ravi", amt: 100050, n: 2, pct: 12.5 },
  { no: "FA2", name: "Sita", amt: 5, n: 1, pct: null },
  { no: "FA1", name: "Anil", amt: 99999, n: 10, pct: 3 },
];

describe("report view helpers", () => {
  it("sorts text naturally and numbers numerically, blanks last", () => {
    expect(applyView(rows, cols, { sort: "no" }).map((r) => r.no)).toEqual(["FA1", "FA2", "FA10"]);
    expect(applyView(rows, cols, { sort: "amt", dir: "desc" }).map((r) => r.amt)).toEqual([100050, 99999, 5]);
    expect(applyView(rows, cols, { sort: "n", dir: "asc" }).map((r) => r.n)).toEqual([1, 2, 10]);
    expect(applyView(rows, cols, { sort: "pct", dir: "asc" }).map((r) => r.no)).toEqual(["FA1", "FA10", "FA2"]);
    expect(applyView(rows, cols, { sort: "pct", dir: "desc" }).map((r) => r.no)).toEqual(["FA10", "FA1", "FA2"]);
  });
  it("ignores an unknown sort column and does not change the input", () => {
    const copy = JSON.stringify(rows);
    expect(applyView(rows, cols, { sort: "x;drop" })).toEqual(rows);
    applyView(rows, cols, { sort: "amt" });
    expect(JSON.stringify(rows)).toBe(copy);
  });
  it("searches text columns only, case-insensitively, as plain text", () => {
    expect(applyView(rows, cols, { search: "RAV" }).length).toBe(1);
    expect(applyView(rows, cols, { search: "%" }).length).toBe(0);
    expect(applyView(rows, cols, { search: "12.5" }).length).toBe(0);
    expect(applyView(rows, cols, { search: "   " }).length).toBe(3);
  });
  it("totals only the columns marked for it, exactly", () => {
    expect(totalsOf(rows, cols)).toEqual({ amt: 200054, n: 13 });
    expect(totalsOf(rows, [{ key: "no", label: "No", type: "text" }])).toBeNull();
    const dim = Array.from({ length: 10 }, () => ({ a: 10 }));
    expect(totalsOf(dim, [{ key: "a", label: "A", type: "money", total: true }])).toEqual({ a: 100 });
  });
  it("formats cells for the screen and for exports", () => {
    expect(formatCell(12345600, "money")).toBe("₹1,23,456.00");
    expect(formatCell(12345600, "money", false)).toBe("1,23,456.00");
    expect(formatCell("2026-04-01", "date")).toBe("01-04-2026");
    expect(formatCell(12.5, "percent")).toBe("12.5%");
    expect(formatCell(12, "percent")).toBe("12%");
    expect(formatCell(null, "money")).toBe("");
    expect(formatCell(0, "money")).toBe("₹0.00");
    expect(csvValue(100050, "money")).toBe("1000.50");
    expect(csvValue(null, "money")).toBe("");
  });
});
