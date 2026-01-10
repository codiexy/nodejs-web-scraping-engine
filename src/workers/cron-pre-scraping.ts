import cron from 'node-cron';
import { OptionsRepository } from '../infrastructure/db/OptionsRepository.js';
import { OptionsService } from '../application/services/OptionsService.js';
import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { InitialScrapingRepository } from '../infrastructure/db/InitialScrapingRepository.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';

/**
 * Pre-Scraping Cron Job (Flatfox Two-Phase Mode - Phase 1)
 * 
 * Fetches property identifiers and minimal metadata from Flatfox Pin API,
 * stores them in the initial_scraping table with status = 0 (Pending),
 * for later processing in Phase 2 (main scraping).
 * 
 * Schedule: Configurable via CRON_PRE_SCRAPING_SCHEDULE env var (default: daily at midnight)
 * 
 * Security & Legal:
 * - Respects rate limiting
 * - Uses proper User-Agent headers
 * - Handles errors gracefully
 * - Prevents duplicates using unique keys
 * 
 * Note: This cron job only runs if ENABLE_FLATFOX=true
 */
class PreScrapingCron {
  private flatfoxScraper: FlatfoxScraper | null = null;
  private isRunning = false;

  constructor() {
    // Only initialize if Flatfox is enabled
    if (config.sites.enableFlatfox) {
      const optionsRepository = new OptionsRepository(logger);
      const optionsService = new OptionsService(optionsRepository, logger);
      const initialScrapingRepository = new InitialScrapingRepository(logger);

      this.flatfoxScraper = new FlatfoxScraper(
        logger,
        optionsService,
        initialScrapingRepository
      );
    }
  }

  async execute(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Pre-scraping cron job is already running, skipping this execution');
      return;
    }

    // Check if Flatfox is enabled
    if (!config.sites.enableFlatfox) {
      logger.debug('Flatfox is not enabled, skipping pre-scraping cron job');
      return;
    }

    if (!this.flatfoxScraper) {
      logger.warn('Flatfox scraper is not initialized, skipping pre-scraping cron job');
      return;
    }

    this.isRunning = true;
    const startTime = Date.now();

    try {
      logger.info('Starting Flatfox pre-scraping cron job (Phase 1)');

      // Execute pre-scraping
      const result = await this.flatfoxScraper.preScraping();

      const duration = Date.now() - startTime;

      logger.info(
        {
          entriesCreated: result.created,
          entriesSkipped: result.skipped,
          durationMs: duration,
        },
        'Pre-scraping cron job completed successfully'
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
        'Pre-scraping cron job failed'
      );
    } finally {
      this.isRunning = false;
    }
  }

  async cleanup(): Promise<void> {
    if (this.flatfoxScraper && 'close' in this.flatfoxScraper && typeof this.flatfoxScraper.close === 'function') {
      await this.flatfoxScraper.close();
    }
    await closePrismaClient();
  }
}

// Initialize cron job with error handling
let preScrapingCron: PreScrapingCron;

try {
  preScrapingCron = new PreScrapingCron();

  // Get cron schedule from environment (default: daily at midnight)
  // Format: "0 0 * * *" = daily at midnight
  // Examples:
  //   "0 */6 * * *" = every 6 hours
  //   "0 2 * * *" = daily at 2 AM
  //   "0 0 * * 0" = weekly on Sunday at midnight
  const cronSchedule = process.env.CRON_PRE_SCRAPING_SCHEDULE || '0 0 * * *';

  logger.info(
    { schedule: cronSchedule, flatfoxEnabled: config.sites.enableFlatfox },
    'Pre-scraping cron job scheduled'
  );

  // Schedule the cron job
  cron.schedule(cronSchedule, async () => {
    await preScrapingCron.execute();
  }, {
    scheduled: true,
    timezone: 'UTC',
  });

  // Execute immediately on startup (optional, can be disabled)
  const runOnStartup = process.env.CRON_PRE_SCRAPING_RUN_ON_STARTUP === 'true';
  if (runOnStartup) {
    logger.info('Executing pre-scraping cron job on startup');
    preScrapingCron.execute().catch((error) => {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Pre-scraping cron job failed on startup'
      );
    });
  }
} catch (error) {
  logger.error(
    { error: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined },
    'Failed to initialize pre-scraping cron job'
  );
  // Don't exit - let PM2 handle restart
  preScrapingCron = null as any;
}

// Handle unhandled errors to prevent crashes
process.on('unhandledRejection', (reason, promise) => {
  logger.error(
    { reason, promise },
    'Unhandled Rejection in pre-scraping cron job'
  );
});

process.on('uncaughtException', (error) => {
  logger.error(
    { error: error.message, stack: error.stack },
    'Uncaught Exception in pre-scraping cron job'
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
  logger.info('Received SIGINT, shutting down pre-scraping cron...');
  try {
    if (preScrapingCron) {
      await preScrapingCron.cleanup();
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
  logger.info('Received SIGTERM, shutting down pre-scraping cron...');
  try {
    if (preScrapingCron) {
      await preScrapingCron.cleanup();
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

logger.info('Pre-scraping cron job initialized and running');

