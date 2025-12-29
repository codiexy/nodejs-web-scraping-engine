import type { IScraper } from '../../domain/interfaces/IScraper.js';
import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Logger } from 'pino';
import { getCutoffDate } from '../../utils/dateFilter.js';

/**
 * Step 1: Initial Fetch (Listing API)
 * 
 * Calls the main listing API, fetches basic property data,
 * inserts records into properties table, and creates queue entries with draft status.
 * Only processes properties from the last 3 months.
 */
export class FetchListingAPI {
  constructor(
    private readonly scrapers: IScraper[],
    private readonly propertyRepository: IPropertyRepository,
    private readonly queueRepository: IQueueRepository,
    private readonly logger: Logger
  ) {}

  async execute(): Promise<{ propertiesCreated: number; queuesCreated: number }> {
    this.logger.info('Fetching listing API (last 3 months only)');

    try {
      // Scrape the listings page to get basic property data
      const properties = await this.scrapers[0].scrapeListingsPage();

      this.logger.info(
        { propertiesFound: properties.length },
        'Listing API scraped successfully'
      );

      let propertiesCreated = 0;
      let queuesCreated = 0;
      let skippedExisting = 0;
      let skippedOld = 0;
      const cutoffDate = getCutoffDate(3);

      // Insert each property and create a queue entry with draft status
      for (const property of properties) {
        try {
          // Get property details URL from otherData
          const propertyDetailsUrl = (property.otherData?.propertyDetailsUrl as string) || 
                                     (property.otherData?.sourceUrl as string);

          if (propertyDetailsUrl) {
            // Check if property already exists in database
            const existingProperty = await this.propertyRepository.findByPropertyDetailsUrl(propertyDetailsUrl);
            
            if (existingProperty) {
              // If property exists and was created more than 3 months ago, skip it
              if (existingProperty.createdAt && existingProperty.createdAt < cutoffDate) {
                skippedOld++;
                this.logger.debug(
                  { 
                    propertyId: existingProperty.id, 
                    propertyUrl: propertyDetailsUrl,
                    createdAt: existingProperty.createdAt
                  },
                  'Skipping property that already exists and is older than 3 months'
                );
                continue;
              } else {
                skippedExisting++;
                this.logger.debug(
                  { 
                    propertyId: existingProperty.id, 
                    propertyUrl: propertyDetailsUrl
                  },
                  'Skipping property that already exists (recent)'
                );
                continue;
              }
            }
          }

          // Create property with basic data
          const createdProperty = await this.propertyRepository.create(property);

          // Create queue entry with draft status
          await this.queueRepository.create(createdProperty.id!, 'draft');

          propertiesCreated++;
          queuesCreated++;

          this.logger.debug(
            { propertyId: createdProperty.id, title: property.title },
            'Property and queue entry created'
          );
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          this.logger.error(
            { propertyTitle: property.title, error: errorMessage },
            'Failed to create property or queue entry'
          );
          // Continue with next property
        }
      }

      this.logger.info(
        { 
          propertiesCreated, 
          queuesCreated,
          skippedExisting,
          skippedOld,
          totalProcessed: properties.length
        },
        'Listing API fetch completed (last 3 months only)'
      );

      return { propertiesCreated, queuesCreated };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      this.logger.error(
        { error: errorMessage },
        'Failed to fetch listing API'
      );

      throw error;
    }
  }
}

