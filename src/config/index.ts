import dotenv from 'dotenv';

dotenv.config();

function getEnv(key: string, defaultValue?: string): string {
  const value = process.env[key];
  if (!value && defaultValue === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value !== undefined ? value : (defaultValue ?? '');
}

function getEnvNumber(key: string, defaultValue?: number): number {
  const value = process.env[key];
  if (!value && defaultValue === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value ? parseInt(value, 10) : defaultValue!;
}

function getEnvBoolean(key: string, defaultValue = false): boolean {
  const value = process.env[key];
  if (value === undefined) {
    return defaultValue;
  }
  return value === 'true' || value === '1';
}

export const config = {
  env: getEnv('NODE_ENV', 'development'),
  logLevel: getEnv('LOG_LEVEL', 'info'),

  db: {
    // Use DATABASE_URL (required for Prisma)
    url: getEnv('DATABASE_URL'),
  },

  scraping: {
    crawlDelayMs: getEnvNumber('CRAWL_DELAY_MS', 2000),
    maxRetries: getEnvNumber('MAX_RETRIES', 3),
    requestTimeoutMs: getEnvNumber('REQUEST_TIMEOUT_MS', 30000),
    maxConcurrentJobs: getEnvNumber('MAX_CONCURRENT_JOBS', 5),
    userAgents: getEnv('USER_AGENTS', '').split(',').filter(Boolean),
  },

  queue: {
    pollIntervalMs: getEnvNumber('QUEUE_POLL_INTERVAL_MS', 5000),
    maxAttempts: getEnvNumber('MAX_QUEUE_ATTEMPTS', 3),
  },

  sites: {
    enableFlatfox: getEnvBoolean('ENABLE_FLATFOX', true),
    enableAlloggiticino: getEnvBoolean('ENABLE_ALLOGGITICINO', true),
  },
} as const;


