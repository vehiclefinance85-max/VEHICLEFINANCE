import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

/** Indian financial year: 1 April to 31 March. Label is the starting calendar year, e.g. 2026 → "2026-27". */
export interface FinancialYear {
  startYear: number;
  label: string;
  from: string; // ISO date, inclusive
  to: string; // ISO date, inclusive
}

export const financialYearOf = (startYear: number): FinancialYear => ({
  startYear,
  label: `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`,
  from: `${startYear}-04-01`,
  to: `${startYear + 1}-03-31`,
});

export const currentFinancialYearStart = (d = new Date()): number => (d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1);

interface Ctx {
  fy: FinancialYear;
  options: FinancialYear[];
  select: (startYear: number) => void;
}
const FyContext = createContext<Ctx | null>(null);

const KEY = "vfe.fy";

export function FinancialYearProvider({ children }: { children: ReactNode }) {
  const current = currentFinancialYearStart();
  const options = useMemo(() => [0, 1, 2, 3, 4].map((i) => financialYearOf(current - i)), [current]);
  const [startYear, setStartYear] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(KEY));
      if (options.some((o) => o.startYear === saved)) return saved;
    } catch {
      /* ignore */
    }
    return current;
  });

  const value = useMemo<Ctx>(
    () => ({
      fy: financialYearOf(startYear),
      options,
      select: (y) => {
        setStartYear(y);
        try {
          localStorage.setItem(KEY, String(y));
        } catch {
          /* ignore */
        }
      },
    }),
    [startYear, options],
  );
  return <FyContext.Provider value={value}>{children}</FyContext.Provider>;
}

export function useFinancialYear(): Ctx {
  const v = useContext(FyContext);
  if (!v) throw new Error("useFinancialYear must be used inside FinancialYearProvider");
  return v;
}
