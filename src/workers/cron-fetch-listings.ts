import cron from 'node-cron';
import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { OptionsRepository } from '../infrastructure/db/OptionsRepository.js';
import { OptionsService } from '../application/services/OptionsService.js';
import { FetchListingAPI } from '../application/usecases/FetchListingAPI.js';
import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { AlloggiticinoScraper } from '../infrastructure/scrapers/AlloggiticinoScraper.js';
import { InitialScrapingRepository } from '../infrastructure/db/InitialScrapingRepository.js';
import type { IScraper } from '../domain/interfaces/IScraper.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';

/**
 * Scrap Properties Cron Job (formerly Listing Fetcher)
 * 
 * Scrapes all properties from the main listing API endpoint,
 * saves basic property data to the properties table,
 * and creates queue entries with draft status for further processing.
 * 
 * Schedule: Configurable via CRON_SCRAP_PROPERTIES_SCHEDULE env var (default: every hour)
 *          Also supports CRON_FETCH_LISTINGS_SCHEDULE for backward compatibility
 * 
 * Security & Legal:
 * - Respects rate limiting (crawlDelayMs)
 * - Uses proper User-Agent headers
 * - Handles errors gracefully
 * - Only scrapes properties from the last 3 months
 */
class ListingFetcherCron {
  private fetchListingAPI: FetchListingAPI;
  private scrapers: IScraper[];
  private optionsService: OptionsService;
  private isRunning = false;

  constructor() {
    this.scrapers = [];
    const optionsRepository = new OptionsRepository(logger);
    this.optionsService = new OptionsService(optionsRepository, logger);
    const initialScrapingRepository = new InitialScrapingRepository(logger);

    if (config.sites.enableFlatfox) {
      const flatfoxScraper = new FlatfoxScraper(
        logger, 
        this.optionsService,
        initialScrapingRepository
      );
      this.scrapers.push(flatfoxScraper);
    }

    if (config.sites.enableAlloggiticino) {
      const alloggiticinoScraper = new AlloggiticinoScraper(logger, this.optionsService);
      this.scrapers.push(alloggiticinoScraper);
    }

    this.fetchListingAPI = new FetchListingAPI(
      this.scrapers,
      new PropertyRepository(logger),
      new QueueRepository(logger),
      logger
    );
  }

  async execute(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Listing fetcher cron job is already running, skipping this execution');
      return;
    }

    this.isRunning = true;
    const startTime = Date.now();

    try {
      logger.info('Starting scrap properties cron job (formerly listing fetcher)');

      // Execute Step 1
      const result = await this.fetchListingAPI.execute();

      const duration = Date.now() - startTime;

      logger.info(
        {
          propertiesCreated: result.propertiesCreated,
          queuesCreated: result.queuesCreated,
          durationMs: duration,
        },
        'Scrap properties cron job completed successfully'
      );
    } catch (error) {
      const duration = Date.now() - startTime;
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logger.error(
        {
          error: errorMessage,
          durationMs: duration,
        },
        'Scrap properties cron job failed'
      );
    } finally {
      this.isRunning = false;
    }
  }

  async cleanup(): Promise<void> {
    for (const scraper of this.scrapers) {
      if ('close' in scraper && typeof scraper.close === 'function') {
        await scraper.close();
      }
    }
    await closePrismaClient();
  }
}

// Initialize cron job with error handling
let listingFetcherCron: ListingFetcherCron;

try {
  listingFetcherCron = new ListingFetcherCron();

  // Get cron schedule from environment (default: every hour at minute 0)
  // Format: "0 * * * *" = every hour
  // Examples:
  //   "0 */6 * * *" = every 6 hours
  //   "0 0 * * *" = daily at midnight
  //   "*/30 * * * *" = every 30 minutes
  // Supports both new (CRON_SCRAP_PROPERTIES_SCHEDULE) and old (CRON_FETCH_LISTINGS_SCHEDULE) env vars
  const cronSchedule = process.env.CRON_SCRAP_PROPERTIES_SCHEDULE || process.env.CRON_FETCH_LISTINGS_SCHEDULE || '0 * * * *';

  logger.info(
    { schedule: cronSchedule },
    'Scrap properties cron job scheduled (formerly listing fetcher)'
  );

  // Schedule the cron job
  cron.schedule(cronSchedule, async () => {
    await listingFetcherCron.execute();
  }, {
    scheduled: true,
    timezone: 'UTC',
  });

  // Execute immediately on startup (optional, can be disabled)
  // Supports both new (CRON_SCRAP_PROPERTIES_RUN_ON_STARTUP) and old (CRON_FETCH_LISTINGS_RUN_ON_STARTUP) env vars
  const runOnStartup = process.env.CRON_SCRAP_PROPERTIES_RUN_ON_STARTUP === 'true' || process.env.CRON_FETCH_LISTINGS_RUN_ON_STARTUP === 'true';
  if (runOnStartup) {
    logger.info('Executing scrap properties cron job on startup');
    listingFetcherCron.execute().catch((error) => {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Scrap properties cron job failed on startup'
      );
    });
  }
} catch (error) {
  logger.error(
    { error: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined },
    'Failed to initialize scrap properties cron job'
  );
  // Don't exit - let PM2 handle restart
  listingFetcherCron = null as any;
}

// Handle unhandled errors to prevent crashes
process.on('unhandledRejection', (reason, promise) => {
  logger.error(
    { reason, promise },
    'Unhandled Rejection in scrap properties cron job'
  );
});

process.on('uncaughtException', (error) => {
  logger.error(
    { error: error.message, stack: error.stack },
    'Uncaught Exception in scrap properties cron job'
  );
  // Don't exit on uncaught exception - let PM2 handle it
});

// Handle graceful shutdown
let isShuttingDown = false;

process.on('SIGINT', async () => {
  if (isShuttingDown) {
    logger.warn('Received SIGINT again, forcing exit...');
    process.exit(1);
    return;
  }
  isShuttingDown = true;
  logger.info('Received SIGINT, shutting down listing fetcher cron...');
  try {
    if (listingFetcherCron) {
      await listingFetcherCron.cleanup();
    }
    process.exit(0);
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Error during cleanup, forcing exit'
    );
    process.exit(1);
  }
});

process.on('SIGTERM', async () => {
  if (isShuttingDown) {
    logger.warn('Received SIGTERM again, forcing exit...');
    process.exit(1);
    return;
  }
  isShuttingDown = true;
  logger.info('Received SIGTERM, shutting down listing fetcher cron...');
  try {
    if (listingFetcherCron) {
      await listingFetcherCron.cleanup();
    }
    process.exit(0);
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Error during cleanup, forcing exit'
    );
    process.exit(1);
  }
});

// Keep process alive - use multiple methods for PM2 compatibility
try {
  process.stdin.resume();
} catch (error) {
  // stdin might not be available in PM2, that's okay
}

// Keep event loop alive with interval (PM2 compatible)
setInterval(() => {
  // Heartbeat to keep process alive
}, 60000); // Every minute

logger.info('Scrap properties cron job initialized and running (formerly listing fetcher)');

