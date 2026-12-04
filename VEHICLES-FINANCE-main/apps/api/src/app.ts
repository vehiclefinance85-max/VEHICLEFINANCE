import { twoFactorRouter } from "./modules/auth/twoFactor.routes.js";
import { searchRouter } from "./modules/search/search.routes.js";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config, webOrigins } from "./config.js";
import { errorHandler } from "./http/errors.js";
import { apiLimiter, noStore, originGuard, rejectNul } from "./http/security.js";
import { accountingRouter } from "./modules/accounting/accounting.routes.js";
import { administrationRouter } from "./modules/administration/administration.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { customersRouter } from "./modules/customers/customers.routes.js";
import { yearEndRouter } from "./modules/accounting/yearEnd.routes.js";
import { documentsRouter } from "./modules/documents/documents.routes.js";
import { lettersRouter } from "./modules/documents/letters.routes.js";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes.js";
import { financeRouter } from "./modules/finance/finance.routes.js";
import { masterRouter } from "./modules/master/master.routes.js";
import { reportsRouter } from "./modules/reports/reports.routes.js";
import { recoveryRouter } from "./modules/recovery/recovery.routes.js";
import { collectionsRouter } from "./modules/transactions/collections.routes.js";
import { receiptsRouter } from "./modules/transactions/receipts.routes.js";
import { settingsRouter } from "./modules/settings/settings.routes.js";
import { usersRouter } from "./modules/users/users.routes.js";
import { vehiclesRouter } from "./modules/vehicles/vehicles.routes.js";

export function createApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: webOrigins(config()), credentials: true }));
  app.use("/api", noStore, apiLimiter(config().RATE_LIMIT_PER_MINUTE), originGuard(webOrigins(config())));
  app.use(express.json({ limit: "256kb" }));
  app.use(cookieParser());
  app.use("/api", rejectNul);

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/auth", twoFactorRouter);
  app.use("/api/users", usersRouter);
  app.use("/api/master", masterRouter);
  app.use("/api/accounting", accountingRouter);
  app.use("/api/accounting", yearEndRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/customers", customersRouter);
  app.use("/api/vehicles", vehiclesRouter);
  app.use("/api/finance", financeRouter);
  app.use("/api/recovery", recoveryRouter);
  app.use("/api/transactions", receiptsRouter);
  app.use("/api/collections", collectionsRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/letters", lettersRouter);
  app.use("/api/reports", reportsRouter);
  app.use("/api/administration", administrationRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api", searchRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}
