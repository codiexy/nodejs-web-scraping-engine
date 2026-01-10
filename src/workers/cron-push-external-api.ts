import cron from 'node-cron';
import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { PushToExternalAPI } from '../application/usecases/PushToExternalAPI.js';
import { logger } from '../utils/logger.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';

/**
 * Upload Scrap Properties Cron Job (formerly External API Pusher)
 * 
 * Reads queue entries with pending status, sends fully processed property data
 * to the external API endpoint using bulk import, updates queue status to done on success,
 * and updates queue status to error on failure with detailed error information.
 * 
 * Schedule: Configurable via CRON_UPLOAD_SCRAP_PROPERTIES_SCHEDULE env var (default: every 2 minutes)
 *          Also supports CRON_PUSH_EXTERNAL_API_SCHEDULE for backward compatibility
 * 
 * Security & Legal:
 * - Uses secure API authentication (Bearer token)
 * - Handles rate limiting from external API
 * - Retries on transient errors
 * - Stores error responses for traceability
 * - Uses bulk import for efficient data transfer
 */
class ExternalApiPusherCron {
  private pushToExternalAPI: PushToExternalAPI;
  private queueRepository: QueueRepository;
  private isRunning = false;
  private batchSize: number;

  constructor() {
    // Supports both new (CRON_UPLOAD_SCRAP_PROPERTIES_BATCH_SIZE) and old (CRON_PUSH_EXTERNAL_API_BATCH_SIZE) env vars
    this.batchSize = parseInt(
      process.env.CRON_UPLOAD_SCRAP_PROPERTIES_BATCH_SIZE || 
      process.env.CRON_PUSH_EXTERNAL_API_BATCH_SIZE || 
      '20', 
      10
    );

    const externalApiUrl = process.env.EXTERNAL_API_URL;
    const externalApiKey = process.env.EXTERNAL_API_KEY;

    if (!externalApiUrl) {
      logger.warn(
        'EXTERNAL_API_URL not set, external API pusher will not be able to push data'
      );
    }

    this.queueRepository = new QueueRepository(logger);

    this.pushToExternalAPI = new PushToExternalAPI(
      new PropertyRepository(logger),
      this.queueRepository,
      externalApiUrl || '',
      externalApiKey,
      logger
    );
  }

  async execute(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Upload scrap properties cron job is already running, skipping this execution');
      return;
    }

    this.isRunning = true;
    const startTime = Date.now();

    try {
      // Check if external API URL is configured
      if (!process.env.EXTERNAL_API_URL) {
        logger.warn('EXTERNAL_API_URL not configured, skipping external API pusher');
        return;
      }

      logger.info('Starting upload scrap properties cron job (formerly external API pusher)');

      // Get queue entries with pending status
      const pendingQueues = await this.queueRepository.findByStatus(
        'pending',
        this.batchSize,
        0
      );

      if (pendingQueues.length === 0) {
        logger.debug('No pending queue entries to process');
        return;
      }

      logger.info(
        { count: pendingQueues.length },
        'Processing pending queue entries (bulk import)'
      );

      // Extract property IDs from pending queues
      const propertyIds = pendingQueues.map((queue) => queue.propertyId);

      // Process all properties in a single bulk import
      try {
        const result = await this.pushToExternalAPI.executeBulk(propertyIds);

        const duration = Date.now() - startTime;

        logger.info(
          {
            total: pendingQueues.length,
            success: result.success,
            failed: result.failed.length,
            failedPropertyIds: result.failed.slice(0, 10), // Log first 10 failed IDs
            durationMs: duration,
          },
          'External API pusher cron job completed (bulk import)'
        );

        // Log warning if there were failures
        if (result.failed.length > 0) {
          logger.warn(
            {
              failedCount: result.failed.length,
              failedPropertyIds: result.failed,
              successCount: result.success,
            },
            'Some properties failed to push to external API - check queue entries with error status'
          );
        }
      } catch (error) {
        const duration = Date.now() - startTime;
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorStack = error instanceof Error ? error.stack : undefined;

        logger.error(
          {
            error: errorMessage,
            stack: errorStack,
            errorType: error?.constructor?.name,
            propertyCount: propertyIds.length,
            propertyIds: propertyIds.slice(0, 10), // Log first 10 for debugging
            durationMs: duration,
          },
          'Bulk import failed - API call or queue update failed'
        );
      }
    } catch (error) {
      const duration = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;

      logger.error(
        {
          error: errorMessage,
          stack: errorStack,
          errorType: error?.constructor?.name,
          durationMs: duration,
        },
        'Upload scrap properties cron job failed - unexpected error in cron execution'
      );
    } finally {
      this.isRunning = false;
    }
  }

  async cleanup(): Promise<void> {
    await closePrismaClient();
  }
}

// Initialize cron job with error handling
let externalApiPusherCron: ExternalApiPusherCron;

try {
  externalApiPusherCron = new ExternalApiPusherCron();

  // Get cron schedule from environment (default: every 2 minutes)
  // Format: "*/2 * * * *" = every 2 minutes
  // Examples:
  //   "*/1 * * * *" = every minute
  //   "*/5 * * * *" = every 5 minutes
  //   "0 * * * *" = every hour
  // Supports both new (CRON_UPLOAD_SCRAP_PROPERTIES_SCHEDULE) and old (CRON_PUSH_EXTERNAL_API_SCHEDULE) env vars
  const cronSchedule = process.env.CRON_UPLOAD_SCRAP_PROPERTIES_SCHEDULE || process.env.CRON_PUSH_EXTERNAL_API_SCHEDULE || '*/2 * * * *';

  logger.info(
    { schedule: cronSchedule, batchSize: externalApiPusherCron['batchSize'] },
    'Upload scrap properties cron job scheduled (formerly external API pusher)'
  );

  // Schedule the cron job
  cron.schedule(cronSchedule, async () => {
    await externalApiPusherCron.execute();
  }, {
    scheduled: true,
    timezone: 'UTC',
  });

  // Execute immediately on startup (optional, can be disabled)
  // Supports both new (CRON_UPLOAD_SCRAP_PROPERTIES_RUN_ON_STARTUP) and old (CRON_PUSH_EXTERNAL_API_RUN_ON_STARTUP) env vars
  const runOnStartup = process.env.CRON_UPLOAD_SCRAP_PROPERTIES_RUN_ON_STARTUP === 'true' || process.env.CRON_PUSH_EXTERNAL_API_RUN_ON_STARTUP === 'true';
  if (runOnStartup) {
    logger.info('Executing upload scrap properties cron job on startup');
    externalApiPusherCron.execute().catch((error) => {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Upload scrap properties cron job failed on startup'
      );
    });
  }
} catch (error) {
  logger.error(
    { error: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined },
    'Failed to initialize upload scrap properties cron job'
  );
  // Don't exit - let PM2 handle restart
  externalApiPusherCron = null as any;
}

// Handle unhandled errors to prevent crashes
process.on('unhandledRejection', (reason, promise) => {
  logger.error(
    { reason, promise },
    'Unhandled Rejection in upload scrap properties cron job'
  );
});

process.on('uncaughtException', (error) => {
  logger.error(
    { error: error.message, stack: error.stack },
    'Uncaught Exception in upload scrap properties cron job'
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
  logger.info('Received SIGINT, shutting down upload scrap properties cron...');
  try {
    if (externalApiPusherCron) {
      await externalApiPusherCron.cleanup();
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
  logger.info('Received SIGTERM, shutting down upload scrap properties cron...');
  try {
    if (externalApiPusherCron) {
      await externalApiPusherCron.cleanup();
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

logger.info('Upload scrap properties cron job initialized and running (formerly external API pusher)');

