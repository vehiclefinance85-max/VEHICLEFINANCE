import { createApp } from "./app.js";
import { config } from "./config.js";
import { assertCryptoReady } from "./security/crypto.js";

const { PORT } = config();
assertCryptoReady();
createApp().listen(PORT, () => {
  console.log(`API listening on http://localhost:${PORT}`);
});
