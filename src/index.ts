import { logger } from './utils/logger.js';
import { config } from './config/index.js';

logger.info(
  {
    env: config.env,
    nodeVersion: process.version,
  },
  'Real Estate Scraper Application'
);

logger.info(`
Usage:
  - Run migrations: npm run migrate
  - Start cron jobs:
    * Listing Fetcher: npm run cron:fetch-listings
    * Property Details Fetcher: npm run cron:fetch-property-details
    * External API Pusher: npm run cron:push-external-api
  - CLI commands: npm run cli help
  - Start dev mode: npm run dev
`);

// This is the main entry point
// The three-step scraping flow is handled by separate cron jobs:
// 1. Listing Fetcher - Fetches all properties from listing API
// 2. Property Details Fetcher - Fetches complete data from HTML pages
// 3. External API Pusher - Sends processed data to external API
logger.info('Application initialized. Use "npm run cron:fetch-listings", "npm run cron:fetch-property-details", and "npm run cron:push-external-api" to start processing.');


