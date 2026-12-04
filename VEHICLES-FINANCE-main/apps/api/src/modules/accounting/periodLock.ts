import type pg from "pg";
import { HttpError } from "../../http/errors.js";

export const fyLabel = (start: number): string => `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
export const fyOf = (isoDate: string): number => (Number(isoDate.slice(5, 7)) >= 4 ? Number(isoDate.slice(0, 4)) : Number(isoDate.slice(0, 4)) - 1);

/**
 * Says so plainly when a date falls inside a closed financial year. The database refuses the posting as well (a trigger),
 * so this exists to give a clear message, not to be the only guard.
 */
export async function assertPeriodOpen(client: pg.Pool | pg.PoolClient, branchId: string, date: string): Promise<void> {
  const r = await client.query<{ fy_start: number }>(
    "SELECT fy_start FROM year_closures WHERE branch_id = $1 AND reopened_at IS NULL AND $2::date <= closed_through ORDER BY fy_start LIMIT 1", [branchId, date]);
  const c = r.rows[0];
  if (c) throw new HttpError(409, `The financial year ${fyLabel(c.fy_start)} is closed for this branch, so nothing dated ${date.split("-").reverse().join("-")} can be posted or reversed. An administrator can reopen the year.`);
}
