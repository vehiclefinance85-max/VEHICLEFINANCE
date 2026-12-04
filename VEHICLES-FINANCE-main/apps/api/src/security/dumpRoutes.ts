// Prints every route as JSON so black-box security scripts can sweep them. Usage: tsx src/security/dumpRoutes.ts
import { createApp } from "../app.js";
import { listRoutes } from "./routeInventory.js";

process.stdout.write(JSON.stringify(listRoutes(createApp()), null, 1));
