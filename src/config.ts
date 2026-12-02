import type { LogLevel } from './log.js';

export interface Config {
  databaseUrl: string;
  /** Launch-time fixture identity (FR-030). Undefined is allowed: tool calls then fail with UNAUTHENTICATED (FR-031). */
  staffId: string | undefined;
  logLevel: LogLevel;
}

const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new ConfigError('DATABASE_URL is required (see .env.example).');
  }

  const rawLevel = (env.LOG_LEVEL ?? 'info').trim().toLowerCase();
  const logLevel = (LOG_LEVELS as readonly string[]).includes(rawLevel) ? (rawLevel as LogLevel) : 'info';

  const staffId = env.EAF_STAFF_ID?.trim() || undefined;

  return { databaseUrl, staffId, logLevel };
}
