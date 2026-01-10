import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Load JSON configuration file from config/json directory
 * @param filename Name of the JSON config file (without .json extension)
 * @returns Parsed JSON object
 */
export function loadJsonConfig<T = unknown>(filename: string): T {
  try {
    const configPath = join(__dirname, 'json', `${filename}.json`);
    const configContent = readFileSync(configPath, 'utf-8');
    return JSON.parse(configContent) as T;
  } catch (error) {
    throw new Error(
      `Failed to load config file: ${filename}.json. Error: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * API Payload Defaults interface
 */
export interface ApiPayloadDefaults {
  address: {
    country: string;
  };
  pricing: {
    currency: string;
  };
  availability: {
    status: string;
  };
  contact: {
    name: string | null;
    phone: string | null;
    email: string | null;
  };
}

/**
 * App Configuration interface
 */
export interface AppConfig {
  scraping: {
    crawlDelayMs: number;
    maxRetries: number;
    requestTimeoutMs: number;
    maxConcurrentJobs: number;
  };
  queue: {
    pollIntervalMs: number;
    maxAttempts: number;
  };
  sites: {
    enableFlatfox: boolean;
    enableAlloggiticino: boolean;
  };
  api: {
    timeout: number;
    downloadAssets: boolean;
  };
}

// Export loaded configs
export const apiPayloadDefaults = loadJsonConfig<ApiPayloadDefaults>('api-payload-defaults');
export const appConfig = loadJsonConfig<AppConfig>('app');

