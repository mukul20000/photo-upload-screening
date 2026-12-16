// #secure
import 'dotenv/config';
import { z } from 'zod';

/**
 * Centralised, fail-fast configuration. Every value is validated at boot; an invalid
 * or missing value aborts startup instead of silently falling back to an insecure default.
 * Secrets are read from the environment (or a secret manager that populates it) — never
 * from source. Error output lists only the offending variable *names*, never values.
 */
const boolString = z.enum(['true', 'false']).transform((v) => v === 'true');

const originList = z
  .string()
  .max(2048)
  .transform((raw) => raw.split(',').map((s) => s.trim()).filter(Boolean))
  .pipe(
    z.array(
      z.string().refine((value) => {
        try {
          const url = new URL(value);
          return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
        } catch {
          return false;
        }
      }, 'must be an absolute origin such as https://app.example.com'),
    ),
  );

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  // Number of trusted reverse-proxy hops in front of the API (0 = directly exposed).
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  CORS_ORIGINS: originList.default([]),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug']).default('info'),

  DATABASE_URL: z.string().min(1).max(2048).refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres URL'),

  S3_BUCKET: z.string().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/),
  S3_REGION: z.string().min(1).max(64).regex(/^[a-z0-9-]+$/),
  S3_ENDPOINT: z
    .string()
    .max(512)
    .url()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  S3_FORCE_PATH_STYLE: boolString.default(false),
  // Plain-HTTP endpoints are only allowed for a local MinIO in development.
  S3_ALLOW_INSECURE_LOCAL_ENDPOINT: boolString.default(false),
  // If-None-Match: * create-only writes (AWS S3, R2, recent MinIO). Disable only for a provider that rejects it.
  S3_CONDITIONAL_WRITES: boolString.default(true),
  S3_PUBLIC_BASE_URL: z
    .string()
    .max(512)
    .url()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  AWS_ACCESS_KEY_ID: z.string().min(1).max(256),
  AWS_SECRET_ACCESS_KEY: z.string().min(1).max(512),

  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  WORKER_TASK_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(60_000),
  WORKER_MAX_OLD_SPACE_MB: z.coerce.number().int().min(256).max(4096).default(1024),
  QUEUE_MAX_PENDING_BYTES: z.coerce.number().int().min(25 * 1024 * 1024).max(4 * 1024 * 1024 * 1024).default(600 * 1024 * 1024),
  MAX_IMAGES_PER_BATCH: z.coerce.number().int().min(1).max(500).default(60),
});

export type AppConfig = z.infer<typeof schema>;

function load(): AppConfig {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'unknown')))];
    // Names only; values may be secrets.
    process.stderr.write(`Invalid configuration for: ${names.join(', ')}. See server/.env.example.\n`);
    process.exit(1);
  }
  const cfg = parsed.data;

  if (cfg.S3_ENDPOINT) {
    const endpoint = new URL(cfg.S3_ENDPOINT);
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
    const insecureAllowed = cfg.S3_ALLOW_INSECURE_LOCAL_ENDPOINT && cfg.NODE_ENV !== 'production' && isLoopback;
    if (endpoint.protocol !== 'https:' && !insecureAllowed) {
      process.stderr.write('Invalid configuration for: S3_ENDPOINT (HTTPS required outside local development).\n');
      process.exit(1);
    }
  }
  if (cfg.S3_PUBLIC_BASE_URL && new URL(cfg.S3_PUBLIC_BASE_URL).protocol !== 'https:' && cfg.NODE_ENV === 'production') {
    process.stderr.write('Invalid configuration for: S3_PUBLIC_BASE_URL (HTTPS required in production).\n');
    process.exit(1);
  }
  return cfg;
}

export const config: AppConfig = load();
// #secure
