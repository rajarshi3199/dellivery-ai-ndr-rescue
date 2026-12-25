import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  MONGODB_URI: z.string().default(''),
  TMS_BASE_URL: z.string().default(''),
  TMS_API_KEY: z.string().default(''),
  TMS_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  TMS_MAX_RPM: z.coerce.number().int().positive().max(30).default(30),
  TMS_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  LLM_PROVIDER: z.enum(['gemini']).default('gemini'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('gemini-3.5-flash-lite'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  ENABLE_EVAL_ENDPOINTS: z
    .string()
    .optional()
    .transform((val) => val === 'true'),
  ENABLE_DEMO_MODE: z
    .string()
    .optional()
    .transform((val) => val !== 'false'),
  OPERATOR_API_KEY: z.string().default(''),
  EVALUATOR_API_KEY: z.string().default(''),
  USD_TO_INR_RATE: z.coerce.number().positive().default(85),
  REMINDER_DELAY_MS: z.coerce.number().int().positive().default(30 * 60 * 1000),
  ESCALATION_DELAY_MS: z.coerce.number().int().positive().default(60 * 60 * 1000),
  REMINDER_WORKER_INTERVAL_MS: z.coerce.number().int().positive().default(60 * 1000),
  ENABLE_REMINDER_WORKER: z
    .string()
    .optional()
    .transform((val) => val !== 'false'),
  ENABLE_MOCK_VOICE_FOLLOWUP: z
    .string()
    .optional()
    .transform((val) => val !== 'false'),
  ALLOW_VOICE_TEST_MODE: z
    .string()
    .optional()
    .transform((val) => val === 'true'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
