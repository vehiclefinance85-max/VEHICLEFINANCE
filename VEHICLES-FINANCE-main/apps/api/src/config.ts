import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /** One origin, or several separated by commas, that the browser app is served from. */
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  /** Requests per minute allowed from one client address across the API. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(1200),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  /** A session unused for this long ends. */
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // base64, 32+ bytes. Generate with: openssl rand -base64 32. Losing this key makes stored IDs unreadable.
  FIELD_ENCRYPTION_KEY: z.string().optional(),
  SEED_ADMIN_USERNAME: z.string().default("admin"),
  SEED_ADMIN_PASSWORD: z.string().optional(),
});

export type Config = z.infer<typeof envSchema>;

export const webOrigins = (c: Config): string[] => c.WEB_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean);

/** Settings that must be right before a production server accepts traffic. Failing to start beats running insecurely. */
export function productionProblems(c: Config): string[] {
  if (c.NODE_ENV !== "production") return [];
  const problems: string[] = [];
  if (!c.FIELD_ENCRYPTION_KEY) problems.push("FIELD_ENCRYPTION_KEY is required in production");
  else if (Buffer.from(c.FIELD_ENCRYPTION_KEY, "base64").length < 32) problems.push("FIELD_ENCRYPTION_KEY must decode to at least 32 bytes");
  for (const o of webOrigins(c)) if (!o.startsWith("https://")) problems.push(`WEB_ORIGIN ${o} must use https in production`);
  if (c.SEED_ADMIN_PASSWORD && c.SEED_ADMIN_PASSWORD.length < 12) problems.push("SEED_ADMIN_PASSWORD is too short for production");
  return problems;
}

let cached: Config | undefined;
export function config(): Config {
  if (!cached) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    const problems = productionProblems(parsed.data);
    if (problems.length) throw new Error(`Unsafe production configuration: ${problems.join("; ")}`);
    cached = parsed.data;
  }
  return cached;
}
