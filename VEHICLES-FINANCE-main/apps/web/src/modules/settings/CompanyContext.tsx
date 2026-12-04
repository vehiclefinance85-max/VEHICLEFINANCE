import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { CompanySettings } from "@vfe/shared";
import { useAuth } from "@/auth/AuthContext";
import { api } from "@/lib/api";

export const PRODUCT_NAME = "Vehicle Finance ERP";
const BLANK: CompanySettings = { companyName: "", address: "", phone: "", email: "", receiptFooter: "" };

interface Ctx { company: CompanySettings; /** Company name, or the product name until one is set. */ displayName: string; set: (c: CompanySettings) => void }
const C = createContext<Ctx>({ company: BLANK, displayName: PRODUCT_NAME, set: () => undefined });

export function CompanyProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [company, setCompany] = useState<CompanySettings>(BLANK);
  useEffect(() => {
    if (!user || user.mustChangePassword) { setCompany(BLANK); return; }
    let off = false;
    api<{ company: CompanySettings }>("/settings/company").then((r) => !off && setCompany(r.company)).catch(() => undefined);
    return () => { off = true; };
  }, [user?.id, user?.mustChangePassword]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback((c: CompanySettings) => setCompany(c), []);
  const value = useMemo(() => ({ company, displayName: company.companyName || PRODUCT_NAME, set }), [company, set]);
  return <C.Provider value={value}>{children}</C.Provider>;
}
export const useCompany = (): Ctx => useContext(C);
