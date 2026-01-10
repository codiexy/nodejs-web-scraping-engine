import dotenv from 'dotenv';
import { appConfig } from './configLoader.js';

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
    crawlDelayMs: getEnvNumber('CRAWL_DELAY_MS', appConfig.scraping.crawlDelayMs),
    maxRetries: getEnvNumber('MAX_RETRIES', appConfig.scraping.maxRetries),
    requestTimeoutMs: getEnvNumber('REQUEST_TIMEOUT_MS', appConfig.scraping.requestTimeoutMs),
    maxConcurrentJobs: getEnvNumber('MAX_CONCURRENT_JOBS', appConfig.scraping.maxConcurrentJobs),
    userAgents: getEnv('USER_AGENTS', '').split(',').filter(Boolean),
  },

  queue: {
    pollIntervalMs: getEnvNumber('QUEUE_POLL_INTERVAL_MS', appConfig.queue.pollIntervalMs),
    maxAttempts: getEnvNumber('MAX_QUEUE_ATTEMPTS', appConfig.queue.maxAttempts),
  },

  sites: {
    enableFlatfox: getEnvBoolean('ENABLE_FLATFOX', appConfig.sites.enableFlatfox),
    enableAlloggiticino: getEnvBoolean('ENABLE_ALLOGGITICINO', appConfig.sites.enableAlloggiticino),
  },

  api: {
    timeout: getEnvNumber('API_TIMEOUT', appConfig.api.timeout),
    downloadAssets: getEnvBoolean('API_DOWNLOAD_ASSETS', appConfig.api.downloadAssets),
  },
} as const;


