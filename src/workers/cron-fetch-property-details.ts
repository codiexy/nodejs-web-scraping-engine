import cron from 'node-cron';
import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { OptionsRepository } from '../infrastructure/db/OptionsRepository.js';
import { OptionsService } from '../application/services/OptionsService.js';
import { FetchPropertyDetails } from '../application/usecases/FetchPropertyDetails.js';
import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { AlloggiticinoScraper } from '../infrastructure/scrapers/AlloggiticinoScraper.js';
import { InitialScrapingRepository } from '../infrastructure/db/InitialScrapingRepository.js';
import type { IScraper } from '../domain/interfaces/IScraper.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';

/**
 * Scrap Property Details Cron Job (formerly Property Details Fetcher)
 * 
 * Reads queue entries with draft status, fetches HTML from property details URLs,
 * parses and extracts complete property data, updates properties with full information,
 * and updates queue status from draft to pending for external API processing.
 * 
 * Schedule: Configurable via CRON_SCRAP_PROPERTY_DETAILS_SCHEDULE env var (default: every 5 minutes)
 *          Also supports CRON_FETCH_PROPERTY_DETAILS_SCHEDULE for backward compatibility
 * 
 * Security & Legal:
 * - Respects rate limiting (crawlDelayMs between requests)
 * - Uses proper User-Agent headers
 * - Handles errors gracefully and marks queue entries as error
 * - Processes in batches to avoid overwhelming the server
 */
class PropertyDetailsFetcherCron {
  private fetchPropertyDetails: FetchPropertyDetails;
  private queueRepository: QueueRepository;
  private scrapers: IScraper[];
  private isRunning = false;
  private batchSize: number;

  constructor() {
    this.scrapers = [];
    // Supports both new (CRON_SCRAP_PROPERTY_DETAILS_BATCH_SIZE) and old (CRON_FETCH_PROPERTY_DETAILS_BATCH_SIZE) env vars
    this.batchSize = parseInt(
      process.env.CRON_SCRAP_PROPERTY_DETAILS_BATCH_SIZE || 
      process.env.CRON_FETCH_PROPERTY_DETAILS_BATCH_SIZE || 
      '10', 
      10
    );
    const optionsRepository = new OptionsRepository(logger);
    const optionsService = new OptionsService(optionsRepository, logger);
    const initialScrapingRepository = new InitialScrapingRepository(logger);

    if (config.sites.enableFlatfox) {
      const flatfoxScraper = new FlatfoxScraper(
        logger, 
        optionsService,
        initialScrapingRepository
      );
      this.scrapers.push(flatfoxScraper);
    }

    if (config.sites.enableAlloggiticino) {
      const alloggiticinoScraper = new AlloggiticinoScraper(logger, optionsService);
      this.scrapers.push(alloggiticinoScraper);
    }

    this.queueRepository = new QueueRepository(logger);

    this.fetchPropertyDetails = new FetchPropertyDetails(
      this.scrapers,
      new PropertyRepository(logger),
      this.queueRepository,
      logger
    );
  }

  async execute(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Scrap property details cron job is already running, skipping this execution');
      return;
    }

    this.isRunning = true;
    const startTime = Date.now();

    try {
      logger.info('Starting scrap property details cron job (formerly property details fetcher)');

      // Get queue entries with draft status
      const draftQueues = await this.queueRepository.findByStatus(
        'draft',
        this.batchSize,
        0
      );

      if (draftQueues.length === 0) {
        logger.debug('No draft queue entries to process');
        return;
      }

      logger.info(
        { count: draftQueues.length },
        'Processing draft queue entries'
      );

      let processed = 0;
      let errors = 0;

      // Process each draft entry with rate limiting
      for (const queue of draftQueues) {
        try {
          await this.fetchPropertyDetails.execute(queue.propertyId);
          processed++;

          // Rate limiting: wait between requests to be respectful
          if (processed < draftQueues.length) {
            await this.sleep(config.scraping.crawlDelayMs);
          }
        } catch (error) {
          errors++;
          const errorMessage =
            error instanceof Error ? error.message : String(error);

          logger.error(
            {
              queueId: queue.id,
              propertyId: queue.propertyId,
              error: errorMessage,
            },
            'Failed to process property details'
          );

          // Continue with next entry
        }
      }

      const duration = Date.now() - startTime;

      logger.info(
        {
          total: draftQueues.length,
          processed,
          errors,
          durationMs: duration,
        },
        'Scrap property details cron job completed successfully'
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
        'Scrap property details cron job failed'
      );
    } finally {
      this.isRunning = false;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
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

// Initialize cron job
const propertyDetailsFetcherCron = new PropertyDetailsFetcherCron();

// Get cron schedule from environment (default: every 5 minutes)
// Format: "*/5 * * * *" = every 5 minutes
// Examples:
//   "*/10 * * * *" = every 10 minutes
//   "*/1 * * * *" = every minute
//   "0 * * * *" = every hour
// Supports both new (CRON_SCRAP_PROPERTY_DETAILS_SCHEDULE) and old (CRON_FETCH_PROPERTY_DETAILS_SCHEDULE) env vars
const cronSchedule = process.env.CRON_SCRAP_PROPERTY_DETAILS_SCHEDULE || process.env.CRON_FETCH_PROPERTY_DETAILS_SCHEDULE || '*/5 * * * *';

logger.info(
  { schedule: cronSchedule, batchSize: propertyDetailsFetcherCron['batchSize'] },
  'Scrap property details cron job scheduled (formerly property details fetcher)'
);

// Schedule the cron job
cron.schedule(cronSchedule, async () => {
  await propertyDetailsFetcherCron.execute();
}, {
  scheduled: true,
  timezone: 'UTC',
});

// Execute immediately on startup (optional, can be disabled)
// Supports both new (CRON_SCRAP_PROPERTY_DETAILS_RUN_ON_STARTUP) and old (CRON_FETCH_PROPERTY_DETAILS_RUN_ON_STARTUP) env vars
const runOnStartup = process.env.CRON_SCRAP_PROPERTY_DETAILS_RUN_ON_STARTUP === 'true' || process.env.CRON_FETCH_PROPERTY_DETAILS_RUN_ON_STARTUP === 'true';
if (runOnStartup) {
  logger.info('Executing scrap property details cron job on startup');
  propertyDetailsFetcherCron.execute().catch((error) => {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Scrap property details cron job failed on startup'
    );
  });
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Received SIGINT, shutting down property details fetcher cron...');
  await propertyDetailsFetcherCron.cleanup();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, shutting down property details fetcher cron...');
  await propertyDetailsFetcherCron.cleanup();
  process.exit(0);
});

logger.info('Scrap property details cron job initialized and running (formerly property details fetcher)');

