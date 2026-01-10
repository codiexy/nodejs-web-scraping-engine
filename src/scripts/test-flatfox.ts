#!/usr/bin/env node
/**
 * Direct test script for Flatfox scraper
 * Usage:
 *   npm run test:flatfox -- --url "https://flatfox.ch/en/flat/.../85632734/"
 *   npm run test:flatfox -- --url "https://flatfox.ch/api/v1/public-listing/?pk=85632922&pk=85632921" --type listings
 *   npm run test:flatfox -- --ids "85632922,85632921,85632916" --type listings
 */

import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { FetchListingAPI } from '../application/usecases/FetchListingAPI.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { logger } from '../utils/logger.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';
import { IScraper } from '../domain/interfaces/IScraper.js';

interface TestOptions {
  url?: string;
  ids?: string;
  type: 'listing' | 'listings';
  save?: boolean;
}

function parseArgs(): TestOptions {
  const args = process.argv.slice(2);
  const options: TestOptions = {
    type: 'listing',
    save: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const nextArg = args[i + 1];

    if (arg === '--url' && nextArg) {
      options.url = nextArg;
      i++;
    } else if (arg === '--ids' && nextArg) {
      options.ids = nextArg;
      i++;
    } else if (arg === '--type' && nextArg) {
      if (nextArg === 'listing' || nextArg === 'listings') {
        options.type = nextArg;
      }
      i++;
    } else if (arg === '--save') {
      options.save = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`
Flatfox Scraper Test Script

Usage:
  npm run test:flatfox -- [options]

Options:
  --url <url>          Property URL or API endpoint with pk parameters
  --ids <ids>          Comma-separated property IDs (e.g., "85632922,85632921")
  --type <type>        Type: 'listing' (single) or 'listings' (multiple) [default: listing]
  --save               Save results to database
  --help, -h           Show this help message

Examples:
  # Test single listing by URL
  npm run test:flatfox -- --url "https://flatfox.ch/en/flat/chemin-du-pre-du-cret-34-1647-corbieres/85632734/"

  # Test multiple listings by API URL
  npm run test:flatfox -- --url "https://flatfox.ch/api/v1/public-listing/?expand=cover_image&pk=85632922&pk=85632921" --type listings

  # Test multiple listings by IDs
  npm run test:flatfox -- --ids "85632922,85632921,85632916" --type listings

  # Test and save to database
  npm run test:flatfox -- --ids "85632922,85632921" --type listings --save
      `);
      process.exit(0);
    }
  }

  return options;
}

async function testSingleListing(save: boolean): Promise<void> {
  logger.info('Testing single listing scrape');

  // Note: Single listing scraping is now done via listings page API
  // Convert single listing URL to API format if needed
  console.log('\n⚠️  Note: Single listing test now uses listings page API');
  console.log('   Use --type listings with a listings API URL instead\n');
  
  if (save) {
    const scraper = new FlatfoxScraper(logger);
    const propertyRepo = new PropertyRepository(logger);
    const queueRepo = new QueueRepository(logger);
    const fetchListingAPI = new FetchListingAPI([scraper as unknown as IScraper], propertyRepo, queueRepo, logger);
    
    try {
      const result = await fetchListingAPI.execute();
      console.log(`\n✅ Saved to database: ${result.propertiesCreated} property(ies)`);
    } catch (error) {
      console.error('\n❌ Error:', error instanceof Error ? error.message : String(error));
    }
  }

  console.log('─'.repeat(60));
}

async function testMultipleListings(save: boolean): Promise<void> {
  logger.info('Testing multiple listings scrape');

  const scraper = new FlatfoxScraper(logger);

  try {
    const result = await scraper.scrapeListingsPage();
    const properties = result.properties;
    
    console.log(`\n✅ Scraping successful! Found ${properties.length} properties (hasMore: ${result.hasMore})\n`);
    
    properties.forEach((property, index) => {
      const otherData = property.otherData as any;
      const price = property.price || otherData?.price?.amount || 'N/A';
      const location = otherData?.location || {};
      const propertyUrl = otherData?.propertyDetailsUrl || 'N/A';
      
      console.log(`${index + 1}. ${property.title}`);
      console.log(`   Price: ${price} CHF`);
      console.log(`   Location: ${location.city || 'N/A'}, ${location.zipCode || 'N/A'}`);
      console.log(`   Rooms: ${otherData?.rooms || 'N/A'}, Size: ${otherData?.size || 'N/A'} m²`);
      console.log(`   URL: ${propertyUrl}`);
      console.log('');
    });

    if (save && properties.length > 0) {
      logger.info(`Saving ${properties.length} properties to database...`);
      const propertyRepo = new PropertyRepository(logger);
      const queueRepo = new QueueRepository(logger);
      const fetchListingAPI = new FetchListingAPI([scraper as unknown as IScraper], propertyRepo, queueRepo, logger);
      
      try {
        const saveResult = await fetchListingAPI.execute();
        console.log(`\n✅ Saved ${saveResult.propertiesCreated} out of ${properties.length} properties to database`);
      } catch (error) {
        logger.error(
          { error: error instanceof Error ? error.message : String(error) },
          'Failed to save properties'
        );
      }
    }

    console.log('─'.repeat(60));
  } catch (error) {
    console.error('\n❌ Error:', error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.stack) {
      console.error('\nStack trace:');
      console.error(error.stack);
    }
    process.exit(1);
  }
}

async function buildUrlFromIds(ids: string): Promise<string> {
  const idArray = ids.split(',').map(id => id.trim()).filter(Boolean);
  
  if (idArray.length === 0) {
    throw new Error('No valid property IDs provided');
  }

  const params = new URLSearchParams();
  params.append('expand', 'cover_image');
  params.append('include', 'is_liked');
  params.append('include', 'is_disliked');
  params.append('include', 'is_subscribed');
  params.append('limit', '0');
  
  idArray.forEach(id => {
    params.append('pk', id);
  });

  return `https://flatfox.ch/api/v1/public-listing/?${params.toString()}`;
}

async function main(): Promise<void> {
  const options = parseArgs();

  if (!options.url && !options.ids) {
    console.error('❌ Error: Either --url or --ids must be provided');
    console.error('Run with --help for usage information');
    process.exit(1);
  }

  try {
    let url = options.url;

    if (options.ids) {
      url = await buildUrlFromIds(options.ids);
      logger.info({ url, ids: options.ids }, 'Built URL from property IDs');
    }

    if (!url) {
      throw new Error('No URL available');
    }

    if (options.type === 'listing') {
      await testSingleListing(options.save || false);
    } else {
      await testMultipleListings(options.save || false);
    }

    await closePrismaClient();
    process.exit(0);
  } catch (error) {
    console.error('\n❌ Fatal error:', error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.stack) {
      console.error('\nStack trace:');
      console.error(error.stack);
    }
    await closePrismaClient();
    process.exit(1);
  }
}

main();

