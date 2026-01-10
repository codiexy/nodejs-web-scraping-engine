import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { FetchListingAPI } from '../application/usecases/FetchListingAPI.js';
import { FetchPropertyDetails } from '../application/usecases/FetchPropertyDetails.js';
import { PushToExternalAPI } from '../application/usecases/PushToExternalAPI.js';
import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { AlloggiticinoScraper } from '../infrastructure/scrapers/AlloggiticinoScraper.js';
import type { IScraper } from '../domain/interfaces/IScraper.js';
import { OptionsRepository } from '../infrastructure/db/OptionsRepository.js';
import { OptionsService } from '../application/services/OptionsService.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';

/**
 * Revised Worker for the new three-step scraping flow:
 * Step 1: FetchListingAPI - triggered manually or via cron
 * Step 2: FetchPropertyDetails - processes draft queue entries
 * Step 3: PushToExternalAPI - processes pending queue entries
 */
class RevisedWorker {
  private queueRepository: QueueRepository;
  private propertyRepository: PropertyRepository;
  private fetchListingAPI: FetchListingAPI;
  private fetchPropertyDetails: FetchPropertyDetails;
  private pushToExternalAPI: PushToExternalAPI;
  private scrapers: IScraper[];
  private running = false;
  private processingStep2 = false;
  private processingStep3 = false;

  constructor() {
    this.queueRepository = new QueueRepository(logger);
    this.propertyRepository = new PropertyRepository(logger);
    this.scrapers = [];

    const optionsRepository = new OptionsRepository(logger);
    const optionsService = new OptionsService(optionsRepository, logger);

    if (config.sites.enableFlatfox) {
      const flatfoxScraper = new FlatfoxScraper(logger, optionsService);
      this.scrapers.push(flatfoxScraper);
    }

    if (config.sites.enableAlloggiticino) {
      const alloggiticinoScraper = new AlloggiticinoScraper(logger, optionsService);
      this.scrapers.push(alloggiticinoScraper);
    }

    this.fetchListingAPI = new FetchListingAPI(
      this.scrapers,
      this.propertyRepository,
      this.queueRepository,
      logger
    );

    this.fetchPropertyDetails = new FetchPropertyDetails(
      this.scrapers,
      this.propertyRepository,
      this.queueRepository,
      logger
    );

    // Get external API URL from config (you may want to add this to config)
    const externalApiUrl = process.env.EXTERNAL_API_URL || '';
    const externalApiKey = process.env.EXTERNAL_API_KEY;

    if (!externalApiUrl) {
      logger.warn('EXTERNAL_API_URL not set, Step 3 (PushToExternalAPI) will be disabled');
    }

    this.pushToExternalAPI = new PushToExternalAPI(
      this.propertyRepository,
      this.queueRepository,
      externalApiUrl,
      externalApiKey,
      logger
    );
  }

  async start(): Promise<void> {
    this.running = true;
    logger.info('Revised worker started');

    // Process Step 2 and Step 3 in parallel
    const step2Promise = this.processStep2();
    const step3Promise = this.processStep3();

    // Wait for both to complete (they run indefinitely until stopped)
    await Promise.all([step2Promise, step3Promise]);

    logger.info('Revised worker stopped');
  }

  /**
   * Step 2: Process draft queue entries and fetch property details
   */
  private async processStep2(): Promise<void> {
    this.processingStep2 = true;
    logger.info('Step 2 processor started (fetching property details)');

    while (this.running && this.processingStep2) {
      try {
        // Get queue entries with draft status
        const draftQueues = await this.queueRepository.findByStatus('draft', 10, 0);

        if (draftQueues.length === 0) {
          // No draft entries, wait before checking again
          await this.sleep(config.queue.pollIntervalMs);
          continue;
        }

        // Process each draft entry
        for (const queue of draftQueues) {
          if (!this.running || !this.processingStep2) {
            break;
          }

          try {
            await this.fetchPropertyDetails.execute(queue.propertyId);
            logger.debug(
              { queueId: queue.id, propertyId: queue.propertyId },
              'Step 2 completed successfully for property'
            );
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const errorStack = error instanceof Error ? error.stack : undefined;
            
            logger.error(
              {
                queueId: queue.id,
                propertyId: queue.propertyId,
                error: errorMessage,
                stack: errorStack,
                errorType: error?.constructor?.name,
              },
              'Failed to process Step 2 for property - error occurred during fetchPropertyDetails'
            );
            // Continue with next entry - error status should be set by FetchPropertyDetails
          }

          // Small delay between processing
          await this.sleep(1000);
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorStack = error instanceof Error ? error.stack : undefined;
        
        logger.error(
          {
            error: errorMessage,
            stack: errorStack,
            errorType: error?.constructor?.name,
          },
          'Step 2 processor error - unexpected error in processor loop'
        );
        await this.sleep(config.queue.pollIntervalMs);
      }
    }

    logger.info('Step 2 processor stopped');
  }

  /**
   * Step 3: Process pending queue entries and push to external API
   */
  private async processStep3(): Promise<void> {
    this.processingStep3 = true;
    logger.info('Step 3 processor started (pushing to external API)');

    while (this.running && this.processingStep3) {
      try {
        // Get queue entries with pending status
        const pendingQueues = await this.queueRepository.findByStatus('pending', 10, 0);

        if (pendingQueues.length === 0) {
          // No pending entries, wait before checking again
          await this.sleep(config.queue.pollIntervalMs);
          continue;
        }

        // Process each pending entry
        for (const queue of pendingQueues) {
          if (!this.running || !this.processingStep3) {
            break;
          }

          try {
            await this.pushToExternalAPI.execute(queue.propertyId);
            logger.debug(
              { queueId: queue.id, propertyId: queue.propertyId },
              'Step 3 completed successfully for property'
            );
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const errorStack = error instanceof Error ? error.stack : undefined;
            
            logger.error(
              {
                queueId: queue.id,
                propertyId: queue.propertyId,
                error: errorMessage,
                stack: errorStack,
                errorType: error?.constructor?.name,
              },
              'Failed to process Step 3 for property - error occurred during pushToExternalAPI'
            );
            // Continue with next entry - error status should be set by PushToExternalAPI
          }

          // Small delay between processing
          await this.sleep(1000);
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorStack = error instanceof Error ? error.stack : undefined;
        
        logger.error(
          {
            error: errorMessage,
            stack: errorStack,
            errorType: error?.constructor?.name,
          },
          'Step 3 processor error - unexpected error in processor loop'
        );
        await this.sleep(config.queue.pollIntervalMs);
      }
    }

    logger.info('Step 3 processor stopped');
  }

  /**
   * Step 1: Fetch listing API (called manually or via cron)
   * This method can be called directly or triggered by a cron job
   */
  async executeStep1(): Promise<void> {
    logger.info('Executing Step 1: FetchListingAPI');
    await this.fetchListingAPI.execute();
  }

  stop(): void {
    this.running = false;
    this.processingStep2 = false;
    this.processingStep3 = false;
    logger.info('Revised worker stopping...');
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async cleanup(): Promise<void> {
    // Close browser instances if any
    for (const scraper of this.scrapers) {
      if ('close' in scraper && typeof scraper.close === 'function') {
        await scraper.close();
      }
    }

    await closePrismaClient();
  }
}

// Handle graceful shutdown
const worker = new RevisedWorker();

process.on('SIGINT', async () => {
  logger.info('Received SIGINT, shutting down gracefully...');
  worker.stop();
  await worker.cleanup();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, shutting down gracefully...');
  worker.stop();
  await worker.cleanup();
  process.exit(0);
});

// Start worker
worker.start().catch((error) => {
  logger.error(
    { error: error instanceof Error ? error.message : String(error) },
    'Revised worker failed to start'
  );
  process.exit(1);
});

// Export for programmatic use
export { RevisedWorker };

