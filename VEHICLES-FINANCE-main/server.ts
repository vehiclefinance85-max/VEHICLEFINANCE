
import express from "express";
import { createApp } from "./apps/api/dist/app.js";
import { assertCryptoReady } from "./apps/api/dist/security/crypto.js";

assertCryptoReady();

const app: express.Express = createApp();

export default app;
