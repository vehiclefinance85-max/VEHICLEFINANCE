import { config } from "../config.js";
import { db, withTransaction } from "./pool.js";
import { audit } from "../security/audit.js";
import { hashPassword } from "../security/password.js";
import { passwordSchema } from "@vfe/shared";

async function main() {
  const cfg = config();
  const pool = db();

  const { rows: existing } = await pool.query("SELECT 1 FROM users LIMIT 1");
  if (existing.length > 0) {
    console.log("Users already exist; seed skipped.");
    await pool.end();
    return;
  }

  const password = cfg.SEED_ADMIN_PASSWORD;
  if (!password) throw new Error("Set SEED_ADMIN_PASSWORD to create the first super admin.");
  const check = passwordSchema.safeParse(password);
  if (!check.success) throw new Error(`SEED_ADMIN_PASSWORD is too weak: ${check.error.issues[0]?.message}`);

  const hash = await hashPassword(password);
  // One transaction: either the whole first-run setup exists, or none of it does.
  await withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO branches (code, name) VALUES ('HO', 'Head Office') RETURNING id",
    );
    const branchId = rows[0]!.id;
    const user = await client.query<{ id: string }>(
      `INSERT INTO users (username, full_name, role, password_hash, must_change_password)
       VALUES ($1, 'System Administrator', 'super_admin', $2, true) RETURNING id`,
      [cfg.SEED_ADMIN_USERNAME, hash],
    );
    const userId = user.rows[0]!.id;
    await client.query("INSERT INTO user_branches (user_id, branch_id) VALUES ($1, $2)", [userId, branchId]);
    await audit({ userId, action: "seed", entity: "user", entityId: userId }, client);
  });

  console.log(`Created super admin "${cfg.SEED_ADMIN_USERNAME}" (password change required at first login).`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
