import pg from "pg";
import { config } from "../config.js";

let pool: pg.Pool | undefined;

export function db(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: config().DATABASE_URL, max: 10 });
  return pool;
}

/** Run fn inside a transaction; commits on success, rolls back on any throw. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
