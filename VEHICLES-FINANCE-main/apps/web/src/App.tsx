import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "@/auth/AuthContext";
import { FinancialYearProvider } from "@/lib/financialYear";
import { AppShell } from "@/layout/AppShell";
import { ChangePasswordPage } from "@/pages/ChangePasswordPage";
import { LoginPage } from "@/pages/LoginPage";
import { ModulePendingPage } from "@/pages/ModulePendingPage";
import { MasterResourcePage } from "@/modules/master/MasterResourcePage";
import { CustomerFormPage } from "@/modules/customers/CustomerFormPage";
import { CustomerProfilePage } from "@/modules/customers/CustomerProfilePage";
import { CustomersPage } from "@/modules/customers/CustomersPage";
import { RecoveryFormPage } from "@/modules/recovery/RecoveryFormPage";
import { RecoveryPage } from "@/modules/recovery/RecoveryPage";
import { RecoveryProfilePage } from "@/modules/recovery/RecoveryProfilePage";
import { FinanceFormPage } from "@/modules/finance/FinanceFormPage";
import { FinancePage } from "@/modules/finance/FinancePage";
import { FinanceProfilePage } from "@/modules/finance/FinanceProfilePage";
import { VehicleFormPage } from "@/modules/vehicles/VehicleFormPage";
import { VehicleProfilePage } from "@/modules/vehicles/VehicleProfilePage";
import { AuditLogPage } from "@/modules/administration/AuditLogPage";
import { RolesPage } from "@/modules/administration/RolesPage";
import { UsersPage } from "@/modules/administration/UsersPage";
import { CompanyProvider } from "@/modules/settings/CompanyContext";
import { AccountPage } from "@/modules/settings/AccountPage";
import { SettingsPage } from "@/modules/settings/SettingsPage";
import { ReportPage } from "@/modules/reports/ReportPage";
import { ReportsHubPage } from "@/modules/reports/ReportsHubPage";
import { VehiclesPage } from "@/modules/vehicles/VehiclesPage";
import { AccountMasterPage } from "@/modules/accounting/AccountMasterPage";
import { ClosuresPage, CustomerLedgerPage, DayBookPage, LedgerPage, OutstandingPage, TrialBalancePage } from "@/modules/accounting/Reports";
import { BalanceSheetPage, ProfitLossPage } from "@/modules/accounting/Statements";
import { OpeningBalancesPage, YearEndPage } from "@/modules/accounting/YearEndPages";
import { VoucherFormPage } from "@/modules/accounting/VoucherFormPage";
import { VouchersPage } from "@/modules/accounting/VouchersPage";
import { VoucherViewPage } from "@/modules/accounting/VoucherViewPage";
import { AgentsPage } from "@/modules/collections/AgentsPage";
import { CollectionsPage } from "@/modules/collections/CollectionsPage";
import { DemandPage } from "@/modules/collections/DemandPage";
import { ReceiptFormPage } from "@/modules/transactions/ReceiptFormPage";
import { DocumentsPage } from "@/modules/transactions/DocumentsPage";
import { LettersPage } from "@/modules/transactions/LettersPage";
import { ReceiptsPage } from "@/modules/transactions/ReceiptsPage";
import { ReceiptViewPage } from "@/modules/transactions/ReceiptViewPage";
import { DashboardPage } from "@/modules/dashboard/DashboardPage";
import { NAV } from "@/navigation";

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <CompanyProvider>
        <FinancialYearProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<AppShell />}>
              <Route index element={<Navigate to="/dashboard" replace />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/administration" element={<Navigate to="/administration/users" replace />} />
              <Route path="/administration/users" element={<UsersPage />} />
              <Route path="/administration/audit" element={<AuditLogPage />} />
              <Route path="/administration/roles" element={<RolesPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/account/password" element={<ChangePasswordPage />} />
              <Route path="/master" element={<Navigate to="/master/lines" replace />} />
              <Route path="/master/:slug" element={<MasterResourcePage />} />
              <Route path="/customers" element={<CustomersPage />} />
              <Route path="/customers/new" element={<CustomerFormPage />} />
              <Route path="/customers/:id" element={<CustomerProfilePage />} />
              <Route path="/customers/:id/edit" element={<CustomerFormPage />} />
              <Route path="/vehicles" element={<VehiclesPage />} />
              <Route path="/vehicles/new" element={<VehicleFormPage />} />
              <Route path="/vehicles/:id" element={<VehicleProfilePage />} />
              <Route path="/vehicles/:id/edit" element={<VehicleFormPage />} />
              <Route path="/finance" element={<Navigate to="/finance/accounts" replace />} />
              <Route path="/finance/recovery" element={<RecoveryPage />} />
              <Route path="/finance/recovery/new" element={<RecoveryFormPage />} />
              <Route path="/finance/recovery/:id" element={<RecoveryProfilePage />} />
              <Route path="/finance/accounts" element={<FinancePage />} />
              <Route path="/finance/accounts/new" element={<FinanceFormPage />} />
              <Route path="/finance/accounts/:id" element={<FinanceProfilePage />} />
              <Route path="/finance/accounts/:id/edit" element={<FinanceFormPage />} />
              <Route path="/transactions" element={<Navigate to="/transactions/receipts" replace />} />
              <Route path="/transactions/receipts" element={<ReceiptsPage />} />
              <Route path="/transactions/receipts/new" element={<ReceiptFormPage />} />
              <Route path="/transactions/receipts/:id" element={<ReceiptViewPage />} />
              <Route path="/transactions/documents" element={<DocumentsPage />} />
              <Route path="/transactions/letters" element={<LettersPage />} />
              <Route path="/transactions/vouchers" element={<VouchersPage />} />
              <Route path="/transactions/vouchers/new" element={<VoucherFormPage />} />
              <Route path="/transactions/vouchers/:id" element={<VoucherViewPage />} />
              <Route path="/accounting" element={<Navigate to="/accounting/accounts" replace />} />
              <Route path="/accounting/accounts" element={<AccountMasterPage />} />
              <Route path="/accounting/day-book" element={<DayBookPage />} />
              <Route path="/accounting/cash-book" element={<LedgerPage mode="cash" />} />
              <Route path="/accounting/bank-book" element={<LedgerPage mode="bank" />} />
              <Route path="/accounting/ledger" element={<LedgerPage mode="general" />} />
              <Route path="/accounting/trial-balance" element={<TrialBalancePage />} />
              <Route path="/accounting/profit-loss" element={<ProfitLossPage />} />
              <Route path="/accounting/balance-sheet" element={<BalanceSheetPage />} />
              <Route path="/accounting/opening-balances" element={<OpeningBalancesPage />} />
              <Route path="/accounting/year-end" element={<YearEndPage />} />
              <Route path="/accounting/customer-ledger" element={<CustomerLedgerPage />} />
              <Route path="/accounting/outstanding" element={<OutstandingPage />} />
              <Route path="/accounting/closures" element={<ClosuresPage />} />
              <Route path="/collections" element={<Navigate to="/collections/due" replace />} />
              <Route path="/collections/due" element={<CollectionsPage />} />
              <Route path="/collections/demand" element={<DemandPage />} />
              <Route path="/collections/agents" element={<AgentsPage />} />
              <Route path="/reports" element={<ReportsHubPage />} />
              <Route path="/reports/:slug" element={<ReportPage />} />
              {NAV.map((n) => (
                <Route key={n.to} path={`${n.to}/*`} element={<ModulePendingPage />} />
              ))}
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Routes>
        </FinancialYearProvider>
        </CompanyProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
