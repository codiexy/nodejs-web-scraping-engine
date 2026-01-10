#!/usr/bin/env node

import { logger } from '../utils/logger.js';
import { FetchPropertyDetails } from '../application/usecases/FetchPropertyDetails.js';
import { PushToExternalAPI } from '../application/usecases/PushToExternalAPI.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { OptionsRepository } from '../infrastructure/db/OptionsRepository.js';
import { OptionsService } from '../application/services/OptionsService.js';
import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { AlloggiticinoScraper } from '../infrastructure/scrapers/AlloggiticinoScraper.js';
import { FetchListingAPI } from '../application/usecases/FetchListingAPI.js';
import { InitialScrapingRepository } from '../infrastructure/db/InitialScrapingRepository.js';
import { config } from '../config/index.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';
import { IScraper } from '../domain/interfaces/IScraper.js';

/**
 * CLI Tool for managing scraping operations
 * 
 * Usage:
 *   npm run cli scrap-properties [url=] [scraper=]
 *   npm run cli scrap-property-details [propertyId=] [limit=]
 *   npm run cli upload-scrap-properties [propertyId=] [limit=]
 *   npm run cli queue:status
 *   npm run cli queue:retry <propertyId>
 *   npm run cli property:list [limit] [offset]
 *   npm run cli property:show <propertyId>
 */

class ScrapingCLI {
  private scrapers: Array<IScraper>;
  private propertyRepository: PropertyRepository;
  private queueRepository: QueueRepository;
  private optionsService: OptionsService;
  private initialScrapingRepository: InitialScrapingRepository;
  private fetchPropertyDetailsUseCase: FetchPropertyDetails;
  private pushToExternalAPI: PushToExternalAPI;
  private flatfoxScraper?: FlatfoxScraper;

  constructor() {
    this.scrapers = [];
    this.propertyRepository = new PropertyRepository(logger);
    this.queueRepository = new QueueRepository(logger);
    this.initialScrapingRepository = new InitialScrapingRepository(logger);
    const optionsRepository = new OptionsRepository(logger);
    this.optionsService = new OptionsService(optionsRepository, logger);

    if (config.sites.enableFlatfox) {
      this.flatfoxScraper = new FlatfoxScraper(
        logger,
        this.optionsService,
        this.initialScrapingRepository
      );
      this.scrapers.push(this.flatfoxScraper as unknown as IScraper);
    }

    if (config.sites.enableAlloggiticino) {
      const alloggiticinoScraper = new AlloggiticinoScraper(logger, this.optionsService);
      this.scrapers.push(alloggiticinoScraper);
    }

    this.fetchPropertyDetailsUseCase = new FetchPropertyDetails(
      this.scrapers,
      this.propertyRepository,
      this.queueRepository,
      logger
    );

    const externalApiUrl = process.env.EXTERNAL_API_URL || '';
    const externalApiKey = process.env.EXTERNAL_API_KEY;

    this.pushToExternalAPI = new PushToExternalAPI(
      this.propertyRepository,
      this.queueRepository,
      externalApiUrl,
      externalApiKey,
      logger
    );
  }

  async fetchListings(urlOrScraper?: string): Promise<void> {
    if (this.scrapers.length === 0) {
      console.error('❌ Error: No scrapers are enabled');
      console.error('   Set ENABLE_FLATFOX=true or ENABLE_ALLOGGITICINO=true in .env file');
      process.exit(1);
      return;
    }

    try {
      // Determine which scraper to use
      let selectedScraper: IScraper | undefined;

      if (urlOrScraper) {
        // Try to find scraper by URL support
        selectedScraper = this.scrapers.find(s => s.supports(urlOrScraper));

        if (!selectedScraper) {
          // Try to find by name
          const scraperName = urlOrScraper.toLowerCase();
          if (scraperName.includes('flatfox') || scraperName === 'flatfox') {
            selectedScraper = this.scrapers.find(s => s.getBaseUrl().includes('flatfox'));
          } else if (scraperName.includes('alloggiticino') || scraperName === 'alloggiticino') {
            selectedScraper = this.scrapers.find(s => s.getBaseUrl().includes('alloggiticino'));
          }
        }

        if (!selectedScraper) {
          console.error(`❌ Error: No scraper found for: ${urlOrScraper}`);
          console.error('   Available scrapers:');
          this.scrapers.forEach(s => {
            console.error(`     - ${s.getBaseUrl()}`);
          });
          process.exit(1);
          return;
        }
      } else {
        // Use first available scraper
        selectedScraper = this.scrapers[0];
      }

      console.log(`\n🔍 Using scraper: ${selectedScraper.getBaseUrl()}\n`);

      // Use FetchListingAPI for consistency with workers
      const fetchListingAPI = new FetchListingAPI(
        [selectedScraper],
        this.propertyRepository,
        this.queueRepository,
        logger
      );

      const result = await fetchListingAPI.execute();

      logger.info(
        {
          propertiesCreated: result.propertiesCreated,
          queuesCreated: result.queuesCreated,
        },
        'Listings fetched successfully'
      );

      console.log(`\n✅ Successfully fetched listings:`);
      console.log(`   Properties created: ${result.propertiesCreated}`);
      console.log(`   Queue entries created: ${result.queuesCreated}\n`);

      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to fetch listings'
      );
      console.error(`\n❌ Error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }

  async fetchPropertyDetails(propertyId?: number, limit: number = 5): Promise<void> {
    try {
      if (propertyId) {
        // Process single property
        logger.info({ propertyId }, 'Manually fetching property details');
        await this.fetchPropertyDetailsUseCase.execute(propertyId);
        logger.info({ propertyId }, 'Property details fetched successfully');
      } else {
        // Process latest draft properties
        logger.info({ limit }, 'Fetching property details for latest draft properties');
        const draftQueues = await this.queueRepository.findByStatus('draft', limit, 0);

        if (draftQueues.length === 0) {
          console.log('\n📭 No draft properties found in queue');
          process.exit(0);
          return;
        }

        console.log(`\n📋 Processing ${draftQueues.length} draft properties...\n`);

        let processed = 0;
        let errors = 0;

        for (const queue of draftQueues) {
          try {
            await this.fetchPropertyDetailsUseCase.execute(queue.propertyId);
            processed++;
            console.log(`  ✅ Property ID ${queue.propertyId} processed`);
          } catch (error) {
            errors++;
            const errorMessage = error instanceof Error ? error.message : String(error);
            console.log(`  ❌ Property ID ${queue.propertyId} failed: ${errorMessage}`);
            logger.error(
              { propertyId: queue.propertyId, error: errorMessage },
              'Failed to fetch property details'
            );
          }
        }

        console.log(`\n📊 Summary: ${processed} processed, ${errors} errors\n`);
      }

      process.exit(0);
    } catch (error) {
      logger.error(
        { propertyId, error: error instanceof Error ? error.message : String(error) },
        'Failed to fetch property details'
      );
      process.exit(1);
    }
  }

  async pushToExternalApi(propertyId?: number, limit: number = 5): Promise<void> {
    try {
      // Check if external API URL is configured
      if (!process.env.EXTERNAL_API_URL) {
        console.error('\n❌ Error: EXTERNAL_API_URL is not configured');
        console.error('   Set EXTERNAL_API_URL in .env file to use this feature');
        process.exit(1);
        return;
      }

      if (propertyId) {
        // Process single property using bulk import
        logger.info({ propertyId }, 'Manually pushing to external API');
        const result = await this.pushToExternalAPI.executeBulk([propertyId]);
        
        if (result.failed.includes(propertyId)) {
          console.error(`\n❌ Property ID ${propertyId} failed to push to external API`);
          process.exit(1);
          return;
        }
        
        console.log(`\n✅ Property ID ${propertyId} pushed successfully\n`);
        logger.info({ propertyId }, 'Successfully pushed to external API');
      } else {
        // Process latest pending properties using bulk import
        logger.info({ limit }, 'Pushing latest pending properties to external API');
        
        // Fetch exactly the requested limit (or as many as available)
        const pendingQueues = await this.queueRepository.findByStatus('pending', limit, 0);

        if (pendingQueues.length === 0) {
          console.log('\n📭 No pending properties found in queue');
          process.exit(0);
          return;
        }

        console.log(`\n📋 Found ${pendingQueues.length} pending properties (requested limit: ${limit})`);
        if (pendingQueues.length < limit) {
          console.log(`   ⚠️  Only ${pendingQueues.length} pending properties available (less than requested limit of ${limit})\n`);
        } else {
          console.log(`   ✅ Processing all ${pendingQueues.length} properties\n`);
        }

        // Extract property IDs
        const propertyIds = pendingQueues.map(q => q.propertyId);

        // Use bulk import for better error handling
        // Process all properties in a single bulk request
        const result = await this.pushToExternalAPI.executeBulk(propertyIds);

        // Display results
        if (result.success > 0) {
          console.log(`  ✅ ${result.success} ${result.success === 1 ? 'property' : 'properties'} pushed successfully`);
        }

        if (result.failed.length > 0) {
          console.log(`  ❌ ${result.failed.length} ${result.failed.length === 1 ? 'property' : 'properties'} failed`);
          result.failed.forEach(propertyId => {
            console.log(`     - Property ID ${propertyId}`);
          });
        }

        // Display summary
        const total = result.success + result.failed.length;
        const skipped = pendingQueues.length - total; // Properties that were skipped (not in pending status, etc.)
        
        if (result.success === total && skipped === 0) {
          console.log(`\n📊 Summary: All ${total} ${total === 1 ? 'property' : 'properties'} processed successfully\n`);
        } else {
          console.log(`\n📊 Summary:`);
          console.log(`   ✅ Success: ${result.success}`);
          console.log(`   ❌ Failed: ${result.failed.length}`);
          if (skipped > 0) {
            console.log(`   ⏭️  Skipped: ${skipped} (not in pending status or other issues)`);
          }
          console.log(`   📋 Total requested: ${limit}`);
          console.log(`   📦 Total found: ${pendingQueues.length}`);
          console.log(`   🔄 Total processed: ${total}\n`);
        }
      }

      process.exit(0);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(
        { propertyId, error: errorMessage },
        'Failed to push to external API'
      );
      console.error(`\n❌ Error: ${errorMessage}\n`);
      process.exit(1);
    }
  }

  async showQueueStatus(): Promise<void> {
    try {
      const draft = await this.queueRepository.findByStatus('draft', 1000, 0);
      const pending = await this.queueRepository.findByStatus('pending', 1000, 0);
      const done = await this.queueRepository.findByStatus('done', 1000, 0);
      const error = await this.queueRepository.findByStatus('error', 1000, 0);

      console.log('\n📊 Queue Status:');
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`  Draft:   ${draft.length}`);
      console.log(`  Pending: ${pending.length}`);
      console.log(`  Done:    ${done.length}`);
      console.log(`  Error:   ${error.length}`);
      console.log(`  Total:   ${draft.length + pending.length + done.length + error.length}`);
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

      if (error.length > 0) {
        console.log('⚠️  Recent Errors:');
        error.slice(0, 5).forEach((q) => {
          console.log(`  - Property ID: ${q.propertyId}, Error: ${JSON.stringify(q.error)}`);
        });
        console.log('');
      }

      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to get queue status'
      );
      process.exit(1);
    }
  }

  async retryQueueEntry(propertyId: number): Promise<void> {
    try {
      const queue = await this.queueRepository.findByPropertyId(propertyId);

      if (!queue) {
        logger.error({ propertyId }, 'Queue entry not found');
        process.exit(1);
        return;
      }

      logger.info({ propertyId, currentStatus: queue.status }, 'Retrying queue entry');

      if (queue.status === 'error') {
        // Reset to draft to retry from property details fetch
        await this.queueRepository.updateStatusByPropertyId(propertyId, 'draft');
        logger.info({ propertyId }, 'Queue entry reset to draft, will be processed by property details fetcher');
      } else if (queue.status === 'pending') {
        // Retry external API push
        await this.pushToExternalApi(propertyId);
        return; // pushToExternalApi handles exit
      } else {
        logger.warn({ propertyId, status: queue.status }, 'Queue entry is not in a retryable state');
        process.exit(1);
        return;
      }

      process.exit(0);
    } catch (error) {
      logger.error(
        { propertyId, error: error instanceof Error ? error.message : String(error) },
        'Failed to retry queue entry'
      );
      process.exit(1);
    }
  }

  /**
   * Bulk update error status to pending for a given table
   * @param tableName - Table name ('queue' or 'initial_scraping')
   * @param limit - Maximum number of entries to update
   */
  async bulkRetryErrors(tableName: string, limit: number): Promise<void> {
    try {
      if (limit <= 0) {
        console.error('❌ Error: Limit must be greater than 0');
        process.exit(1);
        return;
      }

      let updatedCount = 0;
      const normalizedTableName = tableName.toLowerCase().trim();

      if (normalizedTableName === 'queue') {
        // Update Queue table: error -> pending
        updatedCount = await this.queueRepository.bulkUpdateErrorToPending(limit);
        console.log(`\n✅ Updated ${updatedCount} queue entries from error to pending status`);
      } else if (normalizedTableName === 'initial_scraping' || normalizedTableName === 'initialscraping') {
        // Update InitialScraping table: status 2 (error) -> status 0 (pending)
        updatedCount = await this.initialScrapingRepository.bulkUpdateErrorToPending(limit);
        console.log(`\n✅ Updated ${updatedCount} initial_scraping entries from error (status=2) to pending (status=0)`);
      } else {
        console.error(`❌ Error: Unknown table name "${tableName}"`);
        console.error('   Supported tables: queue, initial_scraping');
        process.exit(1);
        return;
      }

      if (updatedCount === 0) {
        console.log(`\nℹ️  No error entries found in ${normalizedTableName} table`);
      }

      logger.info({ tableName: normalizedTableName, limit, updatedCount }, 'Bulk retry errors completed');
      process.exit(0);
    } catch (error) {
      logger.error(
        { tableName, limit, error: error instanceof Error ? error.message : String(error) },
        'Failed to bulk retry errors'
      );
      console.error(`\n❌ Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }

  async listProperties(limit: number = 10, offset: number = 0): Promise<void> {
    try {
      const properties = await this.propertyRepository.findAll(limit, offset);

      console.log(`\n📋 Properties (showing ${properties.length} of ${limit + offset}+):`);
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      properties.forEach((prop) => {
        const price = prop.price ? `CHF ${prop.price}` : 'N/A';
        const url = (prop.otherData as any)?.propertyDetailsUrl || 'N/A';
        console.log(`  ID: ${prop.id} | ${prop.title.substring(0, 50)}... | Price: ${price}`);
        console.log(`      URL: ${url}`);
        console.log('');
      });
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to list properties'
      );
      process.exit(1);
    }
  }

  async showProperty(propertyId: number): Promise<void> {
    try {
      const property = await this.propertyRepository.findById(propertyId);
      const queue = await this.queueRepository.findByPropertyId(propertyId);

      if (!property) {
        logger.error({ propertyId }, 'Property not found');
        process.exit(1);
        return;
      }

      console.log('\n🏠 Property Details:');
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`  ID:          ${property.id}`);
      console.log(`  Title:       ${property.title}`);
      console.log(`  Description: ${property.description || 'N/A'}`);
      console.log(`  Price:       ${property.price ? `CHF ${property.price}` : 'N/A'}`);
      console.log(`  Status:      ${property.status || 'N/A'}`);
      console.log(`  Created:     ${property.createdAt?.toISOString() || 'N/A'}`);
      console.log(`  Updated:     ${property.updatedAt?.toISOString() || 'N/A'}`);

      if (queue) {
        console.log(`\n  Queue Status: ${queue.status}`);
        if (queue.error) {
          console.log(`  Queue Error:  ${JSON.stringify(queue.error, null, 2)}`);
        }
      }

      const otherData = property.otherData as any;
      if (otherData?.propertyDetailsUrl) {
        console.log(`\n  Property URL: ${otherData.propertyDetailsUrl}`);
      }

      console.log('\n  Other Data (JSON):');
      console.log(JSON.stringify(otherData, null, 2));
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

      process.exit(0);
    } catch (error) {
      logger.error(
        { propertyId, error: error instanceof Error ? error.message : String(error) },
        'Failed to show property'
      );
      process.exit(1);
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

  async showPaginationSettings(): Promise<void> {
    try {
      const limit = await this.optionsService.getNumber('flat_fox_limit', 25);
      const offset = await this.optionsService.getNumber('flat_fox_offset', 0);

      console.log('\n📊 Flatfox Pagination Settings:');
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`  Limit:  ${limit}`);
      console.log(`  Offset: ${offset}`);
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to get pagination settings'
      );
      process.exit(1);
    }
  }

  async setPaginationLimit(limit: number): Promise<void> {
    try {
      await this.optionsService.setNumber('flat_fox_limit', limit);
      console.log(`\n✅ Pagination limit set to ${limit}\n`);
      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error), limit },
        'Failed to set pagination limit'
      );
      process.exit(1);
    }
  }

  async setPaginationOffset(offset: number): Promise<void> {
    try {
      await this.optionsService.setNumber('flat_fox_offset', offset);
      console.log(`\n✅ Pagination offset set to ${offset}\n`);
      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error), offset },
        'Failed to set pagination offset'
      );
      process.exit(1);
    }
  }

  async preScraping(): Promise<void> {
    try {
      if (!this.flatfoxScraper) {
        console.error('\n❌ Error: Flatfox scraper is not enabled');
        console.error('   Set ENABLE_FLATFOX=true in .env file');
        process.exit(1);
        return;
      }

      // Check if Flatfox is enabled (when enabled, all features including pre-scraping are available)
      if (process.env.ENABLE_FLATFOX !== 'true') {
        console.error('\n❌ Error: Flatfox scraper is not enabled');
        console.error('   Set ENABLE_FLATFOX=true in .env file');
        process.exit(1);
        return;
      }

      console.log('\n🔍 Starting Flatfox pre-scraping (Phase 1)...\n');

      const result = await this.flatfoxScraper.preScraping();

      console.log(`\n✅ Pre-scraping completed:`);
      console.log(`   Entries created: ${result.created}`);
      console.log(`   Entries skipped (duplicates): ${result.skipped}\n`);

      process.exit(0);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Pre-scraping failed'
      );
      console.error(`\n❌ Error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }

  showHelp(): void {
    // ANSI color codes
    const colors = {
      reset: '\x1b[0m',
      bright: '\x1b[1m',
      dim: '\x1b[2m',
      red: '\x1b[31m',
      green: '\x1b[32m',
      yellow: '\x1b[33m',
      blue: '\x1b[34m',
      magenta: '\x1b[35m',
      cyan: '\x1b[36m',
      white: '\x1b[37m',
    };

    const title = (text: string) => `${colors.bright}${colors.cyan}${text}${colors.reset}`;
    const command = (text: string) => `${colors.green}${text}${colors.reset}`;
    const option = (text: string) => `${colors.yellow}${text}${colors.reset}`;
    const description = (text: string) => `${colors.dim}${text}${colors.reset}`;
    const section = (text: string) => `${colors.bright}${colors.magenta}${text}${colors.reset}`;
    const example = (text: string) => `${colors.dim}${colors.cyan}  ${text}${colors.reset}`;

    console.log('');
    console.log(title('╔════════════════════════════════════════════════════════════════╗'));
    console.log(title('║                                                              ║'));
    console.log(title('║') + `     ${colors.bright}${colors.white}Real Estate Scraper CLI${colors.reset}     ` + title('║'));
    console.log(title('║                                                              ║'));
    console.log(title('╚════════════════════════════════════════════════════════════════╝'));
    console.log('');

    console.log(`${colors.bright}USAGE:${colors.reset}`);
    console.log(`  ${command('npm run cli')} ${option('<command>')} ${option('[arguments]')}`);
    console.log(`  ${colors.dim}Arguments format: key=value (e.g., limit=10, propertyId=42)${colors.reset}`);
    console.log('');

    console.log(`${section('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
    console.log('');

    // Scraping Commands
    console.log(`${section('SCRAPING COMMANDS')}`);
    console.log('');

    console.log(`  ${command('pre-scraping')}`);
    console.log(`    ${description('Phase 1: Pre-scrape Flatfox properties from Pin API (stores in initial_scraping table)')}`);
    console.log('');
    console.log(`    ${colors.dim}Requirements:${colors.reset}`);
    console.log(`      ${description('• ENABLE_FLATFOX=true in .env (enables all Flatfox features)')}`);
    console.log('');
    console.log(`    ${colors.dim}What it does:${colors.reset}`);
    console.log(`      ${description('• Fetches property identifiers from Pin API')}`);
    console.log(`      ${description('• Stores minimal metadata in initial_scraping table')}`);
    console.log(`      ${description('• Prevents duplicates using unique_key + unique_value')}`);
    console.log(`      ${description('• Sets status to Pending (0) for Phase 2 processing')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli pre-scraping'));
    console.log('');

    console.log(`  ${command('scrap-properties')} ${option('[url-or-scraper]')} ${option('[url=]')} ${option('[scraper=]')}`);
    console.log(`    ${description('Scrape property listings from enabled scrapers')}`);
    console.log('');
    console.log(`    ${colors.dim}Arguments:${colors.reset}`);
    console.log(`      ${option('url-or-scraper')}  ${description('Optional. URL or scraper name (flatfox/alloggiticino)')}`);
    console.log('');
    console.log(`    ${colors.dim}Options:${colors.reset}`);
    console.log(`      ${option('url=')}        ${description('Optional. URL to scrape (e.g., url="https://www.alloggiticino.ch/appartamenti/")')}`);
    console.log(`      ${option('scraper=')}    ${description('Optional. Scraper name (e.g., scraper=flatfox)')}`);
    console.log('');
    console.log(`    ${colors.dim}Details:${colors.reset}`);
    console.log(`      ${description('• If URL provided: uses scraper that supports the URL')}`);
    console.log(`      ${description('• If scraper name provided: uses that specific scraper')}`);
    console.log(`      ${description('• If not provided: uses first enabled scraper')}`);
    console.log(`      ${description('• Alloggiticino: scrapes from alloggiticino.ch/appartamenti/')}`);
    console.log(`      ${description('• Flatfox: uses pagination from options table OR Phase 2 (if pre-scraping enabled)')}`);
    console.log('');
    console.log(`    ${colors.dim}Examples:${colors.reset}`);
    console.log(example('npm run cli scrap-properties alloggiticino'));
    console.log(example('npm run cli scrap-properties url="https://www.alloggiticino.ch/appartamenti/"'));
    console.log(example('npm run cli scrap-properties scraper=flatfox'));
    console.log(example('npm run cli scrap-properties'));
    console.log('');

    console.log(`  ${command('scrap-property-details')} ${option('[propertyId=]')} ${option('[limit=]')}`);
    console.log(`    ${description('Scrape complete property details from HTML pages')}`);
    console.log('');
    console.log(`    ${colors.dim}Options:${colors.reset}`);
    console.log(`      ${option('propertyId=')}  ${description('Optional. Specific property ID to process (e.g., propertyId=42)')}`);
    console.log(`      ${option('limit=')}        ${description('Optional. Number of draft properties to process (e.g., limit=10, default: 5)')}`);
    console.log('');
    console.log(`    ${colors.dim}Details:${colors.reset}`);
    console.log(`      ${description('• If propertyId provided: processes that specific property')}`);
    console.log(`      ${description('• If limit provided: processes that many draft properties (e.g., limit=20)')}`);
    console.log(`      ${description('• If neither provided: processes 5 draft properties (default)')}`);
    console.log('');
    console.log(`    ${colors.dim}Examples:${colors.reset}`);
    console.log(example('npm run cli scrap-property-details propertyId=42'));
    console.log(example('npm run cli scrap-property-details limit=10'));
    console.log(example('npm run cli scrap-property-details limit=20'));
    console.log(example('npm run cli scrap-property-details'));
    console.log('');

    console.log(`  ${command('upload-scrap-properties')} ${option('[propertyId=]')} ${option('[limit=]')}`);
    console.log(`    ${description('Upload scraped properties to external API (bulk import)')}`);
    console.log('');
    console.log(`    ${colors.dim}Options:${colors.reset}`);
    console.log(`      ${option('propertyId=')}  ${description('Optional. Specific property ID to upload (e.g., propertyId=42)')}`);
    console.log(`      ${option('limit=')}        ${description('Optional. Number of pending properties to process (e.g., limit=10, default: 5)')}`);
    console.log('');
    console.log(`    ${colors.dim}Examples:${colors.reset}`);
    console.log(example('npm run cli upload-scrap-properties propertyId=42'));
    console.log(example('npm run cli upload-scrap-properties limit=10'));
    console.log(example('npm run cli upload-scrap-properties'));
    console.log('');

    // Queue Commands
    console.log(`${section('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
    console.log('');
    console.log(`${section('QUEUE COMMANDS')}`);
    console.log('');

    console.log(`  ${command('queue:status')}`);
    console.log(`    ${description('Display queue status summary (draft, pending, done, error)')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli queue:status'));
    console.log('');

    console.log(`  ${command('queue:retry')} ${option('<propertyId>')}`);
    console.log(`    ${description('Retry a failed queue entry')}`);
    console.log('');
    console.log(`    ${colors.dim}Arguments:${colors.reset}`);
    console.log(`      ${option('propertyId')}  ${description('Required. Property ID to retry')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli queue:retry 42'));
    console.log('');

    console.log(`  ${command('retry-errors')} ${option('table=')} ${option('limit=')}`);
    console.log(`    ${description('Bulk update error status to pending for a given table')}`);
    console.log('');
    console.log(`    ${colors.dim}Options:${colors.reset}`);
    console.log(`      ${option('table=')}  ${description('Required. Table name (queue or initial_scraping)')}`);
    console.log(`      ${option('limit=')}  ${description('Required. Maximum number of entries to update (e.g., limit=50)')}`);
    console.log('');
    console.log(`    ${colors.dim}Details:${colors.reset}`);
    console.log(`      ${description('• queue: Updates error status to pending in queue table')}`);
    console.log(`      ${description('• initial_scraping: Updates error status (2) to pending (0) in initial_scraping table')}`);
    console.log(`      ${description('• Updates oldest error entries first')}`);
    console.log('');
    console.log(`    ${colors.dim}Examples:${colors.reset}`);
    console.log(example('npm run cli retry-errors table=queue limit=50'));
    console.log(example('npm run cli retry-errors table=initial_scraping limit=100'));
    console.log('');

    // Property Commands
    console.log(`${section('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
    console.log('');
    console.log(`${section('PROPERTY COMMANDS')}`);
    console.log('');

    console.log(`  ${command('property:list')} ${option('[limit]')} ${option('[offset]')}`);
    console.log(`    ${description('List properties from database')}`);
    console.log('');
    console.log(`    ${colors.dim}Arguments:${colors.reset}`);
    console.log(`      ${option('limit')}   ${description('Optional. Number of properties to show (default: 10)')}`);
    console.log(`      ${option('offset')}  ${description('Optional. Starting position (default: 0)')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli property:list 20 0'));
    console.log('');

    console.log(`  ${command('property:show')} ${option('<propertyId>')}`);
    console.log(`    ${description('Show detailed information about a specific property')}`);
    console.log('');
    console.log(`    ${colors.dim}Arguments:${colors.reset}`);
    console.log(`      ${option('propertyId')}  ${description('Required. Property ID to display')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli property:show 42'));
    console.log('');

    // Pagination Commands
    console.log(`${section('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
    console.log('');
    console.log(`${section('PAGINATION COMMANDS')}`);
    console.log('');

    console.log(`  ${command('pagination:show')}`);
    console.log(`    ${description('Display current pagination settings (limit and offset)')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli pagination:show'));
    console.log('');

    console.log(`  ${command('pagination:set-limit')} ${option('<limit>')}`);
    console.log(`    ${description('Set the pagination limit (number of properties per page)')}`);
    console.log('');
    console.log(`    ${colors.dim}Arguments:${colors.reset}`);
    console.log(`      ${option('limit')}  ${description('Required. Number of properties per page')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli pagination:set-limit 50'));
    console.log('');

    console.log(`  ${command('pagination:set-offset')} ${option('<offset>')}`);
    console.log(`    ${description('Set the pagination offset (starting position)')}`);
    console.log('');
    console.log(`    ${colors.dim}Arguments:${colors.reset}`);
    console.log(`      ${option('offset')}  ${description('Required. Starting position (0-based)')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli pagination:set-offset 0'));
    console.log('');

    // Help Command
    console.log(`${section('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
    console.log('');
    console.log(`${section('HELP')}`);
    console.log('');

    console.log(`  ${command('help')}`);
    console.log(`    ${description('Display this help message')}`);
    console.log('');
    console.log(`    ${colors.dim}Example:${colors.reset}`);
    console.log(example('npm run cli help'));
    console.log('');

    console.log(`${section('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')}`);
    console.log('');
    console.log(`${colors.dim}For more information, visit: https://github.com/your-repo/webscraping${colors.reset}`);
    console.log('');
    process.exit(0);
  }
}

/**
 * Parse command line flags (key=value or --key=value format)
 * Supports both formats for flexibility
 */
function parseFlags(args: string[]): Record<string, string | undefined> {
  const flags: Record<string, string | undefined> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    // Handle key=value format (preferred, no -- prefix)
    if (arg.includes('=') && !arg.startsWith('--')) {
      const [key, value] = arg.split('=', 2);
      flags[key] = value || undefined;
    }
    // Handle --key=value format (backward compatibility)
    else if (arg.startsWith('--') && arg.includes('=')) {
      const [key, value] = arg.substring(2).split('=', 2);
      flags[key] = value || undefined;
    }
    // Handle --key value format (backward compatibility)
    else if (arg.startsWith('--')) {
      const key = arg.substring(2);
      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith('--') && !nextArg.includes('=')) {
        flags[key] = nextArg;
        i++; // Skip the next argument as it's the value
      } else {
        flags[key] = undefined;
      }
    }
  }

  return flags;
}

// Parse command line arguments
// When using npm run, arguments after -- are passed to the script
// Example: npm run cli scrap-property-details limit=10
// Note: If -- appears as first arg, skip it (it's the npm separator)
let args = process.argv.slice(2);

if (args.length > 0 && args[0] === '--') {
  args = args.slice(1); // Skip the -- separator
}

const cli = new ScrapingCLI();

// Debug: Log arguments to help diagnose issues
if (process.env.DEBUG_CLI === 'true') {
  console.log('DEBUG - process.argv:', process.argv);
  console.log('DEBUG - args (after -- handling):', args);
}

if (args.length === 0 || args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
  cli.showHelp();
} else {
  const command = args[0];
  const commandArgs = args.slice(1);
  const flags = parseFlags(commandArgs);

  // Debug: Log parsed flags
  if (process.env.DEBUG_CLI === 'true') {
    console.log('DEBUG - command:', command);
    console.log('DEBUG - commandArgs:', commandArgs);
    console.log('DEBUG - flags:', flags);
  }

  (async () => {
    try {
      switch (command) {
        case 'pre-scraping': {
          await cli.preScraping();
          break;
        }

        case 'scrap-properties': {
          // Support flags (url= or scraper=) and positional argument
          const urlOrScraper = flags.url || flags.scraper || commandArgs.find(arg => !arg.includes('=')) || undefined;
          await cli.fetchListings(urlOrScraper);
          break;
        }

        // Backward compatibility: keep old command name
        case 'fetch-listings': {
          const urlOrScraper = flags.url || flags.scraper || commandArgs.find(arg => !arg.includes('=')) || undefined;
          await cli.fetchListings(urlOrScraper);
          break;
        }

        case 'scrap-property-details': {
          let propertyId: number | undefined;
          let limit = 5;

          // Parse flags: propertyId= or limit=
          if (flags.propertyId) {
            const parsed = parseInt(flags.propertyId, 10);
            if (!isNaN(parsed) && parsed > 0) {
              propertyId = parsed;
            }
          }

          // Parse limit= flag
          if (flags.limit) {
            const parsed = parseInt(flags.limit, 10);
            if (!isNaN(parsed) && parsed > 0) {
              limit = parsed;
            } else {
              console.error(`\n❌ Error: Invalid limit value: ${flags.limit}`);
              console.error('   Limit must be a positive number\n');
              process.exit(1);
            }
          }

          await cli.fetchPropertyDetails(propertyId, limit);
          break;
        }

        // Backward compatibility: keep old command name
        case 'fetch-property-details': {
          let propertyId: number | undefined;
          let limit = 5;

          // Support both old positional and new flag format
          if (flags.propertyId) {
            const parsed = parseInt(flags.propertyId, 10);
            if (!isNaN(parsed)) {
              propertyId = parsed;
            }
          } else if (commandArgs.length > 0 && commandArgs[0] && !commandArgs[0].startsWith('--')) {
            const firstArg = parseInt(commandArgs[0], 10);
            if (!isNaN(firstArg)) {
              propertyId = firstArg;
            }
          }

          if (flags.limit) {
            const parsed = parseInt(flags.limit, 10);
            if (!isNaN(parsed)) {
              limit = parsed;
            }
          } else if (!propertyId && commandArgs.length > 1 && !commandArgs[1].startsWith('--')) {
            const parsedLimit = parseInt(commandArgs[1], 10);
            if (!isNaN(parsedLimit)) {
              limit = parsedLimit;
            }
          }

          await cli.fetchPropertyDetails(propertyId, limit);
          break;
        }

        case 'upload-scrap-properties': {
          let propertyId: number | undefined;
          let limit = 5;

          // Parse flags: propertyId= or limit=
          if (flags.propertyId) {
            const parsed = parseInt(flags.propertyId, 10);
            if (!isNaN(parsed) && parsed > 0) {
              propertyId = parsed;
            }
          }

          if (flags.limit) {
            const parsed = parseInt(flags.limit, 10);
            if (!isNaN(parsed) && parsed > 0) {
              limit = parsed;
            } else {
              console.error(`\n❌ Error: Invalid limit value: ${flags.limit}`);
              console.error('   Limit must be a positive number\n');
              process.exit(1);
            }
          }

          await cli.pushToExternalApi(propertyId, limit);
          break;
        }

        // Backward compatibility: keep old command name
        case 'push-external-api': {
          let propertyId: number | undefined;
          let limit = 5;

          // Support both old positional and new flag format
          if (flags.propertyId) {
            const parsed = parseInt(flags.propertyId, 10);
            if (!isNaN(parsed)) {
              propertyId = parsed;
            }
          } else if (commandArgs.length > 0 && commandArgs[0] && !commandArgs[0].startsWith('--')) {
            const firstArg = parseInt(commandArgs[0], 10);
            if (!isNaN(firstArg)) {
              propertyId = firstArg;
            }
          }

          if (flags.limit) {
            const parsed = parseInt(flags.limit, 10);
            if (!isNaN(parsed)) {
              limit = parsed;
            }
          } else if (!propertyId && commandArgs.length > 1 && !commandArgs[1].startsWith('--')) {
            const parsedLimit = parseInt(commandArgs[1], 10);
            if (!isNaN(parsedLimit)) {
              limit = parsedLimit;
            }
          }

          await cli.pushToExternalApi(propertyId, limit);
          break;
        }

        case 'queue:status':
          await cli.showQueueStatus();
          break;

        case 'queue:retry':
          if (commandArgs.length < 1) {
            console.error('Error: Property ID is required');
            console.error('Usage: npm run cli queue:retry <propertyId>');
            process.exit(1);
          }
          await cli.retryQueueEntry(parseInt(commandArgs[0], 10));
          break;

        case 'retry-errors': {
          const tableName = flags.table;
          const limitStr = flags.limit;

          if (!tableName) {
            console.error('\n❌ Error: Table name is required');
            console.error('   Usage: npm run cli retry-errors table=<tableName> limit=<limit>');
            console.error('   Supported tables: queue, initial_scraping\n');
            process.exit(1);
          }

          if (!limitStr) {
            console.error('\n❌ Error: Limit is required');
            console.error('   Usage: npm run cli retry-errors table=<tableName> limit=<limit>');
            console.error('   Example: npm run cli retry-errors table=queue limit=50\n');
            process.exit(1);
          }

          const limit = parseInt(limitStr, 10);
          if (isNaN(limit) || limit <= 0) {
            console.error(`\n❌ Error: Invalid limit value: ${limitStr}`);
            console.error('   Limit must be a positive number\n');
            process.exit(1);
          }

          await cli.bulkRetryErrors(tableName, limit);
          break;
        }

        case 'pagination:show':
          await cli.showPaginationSettings();
          break;

        case 'pagination:set-limit':
          if (commandArgs.length < 1) {
            console.error('Error: Limit value is required');
            console.error('Usage: npm run cli pagination:set-limit <limit>');
            process.exit(1);
          }
          const limitValue = parseInt(commandArgs[0], 10);
          if (isNaN(limitValue) || limitValue < 1) {
            console.error('Error: Limit must be a positive number');
            process.exit(1);
          }
          await cli.setPaginationLimit(limitValue);
          break;

        case 'pagination:set-offset':
          if (commandArgs.length < 1) {
            console.error('Error: Offset value is required');
            console.error('Usage: npm run cli pagination:set-offset <offset>');
            process.exit(1);
          }
          const offsetValue = parseInt(commandArgs[0], 10);
          if (isNaN(offsetValue) || offsetValue < 0) {
            console.error('Error: Offset must be a non-negative number');
            process.exit(1);
          }
          await cli.setPaginationOffset(offsetValue);
          break;

        case 'property:list':
          const limit = commandArgs[0] ? parseInt(commandArgs[0], 10) : 10;
          const offset = commandArgs[1] ? parseInt(commandArgs[1], 10) : 0;
          await cli.listProperties(limit, offset);
          break;

        case 'property:show':
          if (commandArgs.length < 1) {
            console.error('Error: Property ID is required');
            console.error('Usage: npm run cli property:show <propertyId>');
            process.exit(1);
          }
          await cli.showProperty(parseInt(commandArgs[0], 10));
          break;

        default:
          console.error(`Error: Unknown command "${command}"`);
          cli.showHelp();
          process.exit(1);
      }
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'CLI command failed'
      );
      process.exit(1);
    } finally {
      await cli.cleanup();
    }
  })();
}

