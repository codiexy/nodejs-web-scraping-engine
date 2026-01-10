import type { IScraper } from '../../domain/interfaces/IScraper.js';
import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Property } from '../../domain/entities/Property.js';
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
      // Collect properties from all enabled scrapers
      const allProperties: Property[] = [];
      
      // Configuration: Number of properties to fetch per scraper per round
      const PROPERTIES_PER_ROUND = 5;
      const MAX_ROUNDS = 200; // Safety limit to prevent infinite loops
      const DELAY_BETWEEN_ROUNDS = 1000; // 1 second delay between rounds
      
      // Round-robin approach: Alternate between scrapers with limited properties per round
      // Each scraper maintains its own state (continueFrom) to resume where it left off
      const scraperStates = this.scrapers.map((scraper) => ({
        scraper,
        hasMore: true,
        continueFrom: undefined as unknown, // Scraper-specific state (offset for Flatfox, page for Alloggiticino)
        totalFetched: 0,
        roundsProcessed: 0,
      }));
      
      let round = 0;
      let hasMoreData = true;
      
      this.logger.info(
        { 
          scrapersCount: this.scrapers.length,
          propertiesPerRound: PROPERTIES_PER_ROUND,
          maxRounds: MAX_ROUNDS,
          strategy: 'round-robin-with-pagination'
        },
        'Starting round-robin scraping with pagination'
      );
      
      // Round-robin loop: Each scraper fetches PROPERTIES_PER_ROUND properties in turn
      while (hasMoreData && round < MAX_ROUNDS) {
        round++;
        hasMoreData = false;
        
        this.logger.debug({ round }, 'Starting round-robin round');
        
        // Process each scraper in this round
        for (let i = 0; i < scraperStates.length; i++) {
          const state = scraperStates[i];
          const { scraper } = state;
          
          // Skip if this scraper has no more data
          if (!state.hasMore) {
            continue;
          }
          
          try {
            this.logger.debug(
              { 
                scraper: scraper.getBaseUrl(), 
                round,
                scraperIndex: i,
                alreadyFetched: state.totalFetched,
                continueFrom: state.continueFrom
              },
              'Fetching batch from scraper'
            );
            
            const startTime = Date.now();
            
            // Fetch PROPERTIES_PER_ROUND properties from this scraper
            const result = await scraper.scrapeListingsPage({
              limit: PROPERTIES_PER_ROUND,
              continueFrom: state.continueFrom,
            });
            
            const duration = Date.now() - startTime;
            
            // Update scraper state
            state.hasMore = result.hasMore;
            state.continueFrom = result.nextContinueFrom;
            state.totalFetched += result.properties.length;
            state.roundsProcessed++;
            
            if (result.properties.length > 0) {
              allProperties.push(...result.properties);
              hasMoreData = true;
              
              this.logger.info(
                {
                  scraper: scraper.getBaseUrl(),
                  round,
                  fetchedThisRound: result.properties.length,
                  totalFetched: state.totalFetched,
                  hasMore: result.hasMore,
                  duration: `${duration}ms`
                },
                'Scraper batch completed in round'
              );
            } else {
              this.logger.debug(
                { scraper: scraper.getBaseUrl(), round },
                'Scraper returned no properties in this round'
              );
            }
            
            // If no more data available for this scraper
            if (!result.hasMore) {
              this.logger.info(
                { scraper: scraper.getBaseUrl(), totalFetched: state.totalFetched, roundsProcessed: state.roundsProcessed },
                'Scraper exhausted - no more properties available'
              );
            }
          } catch (error) {
            this.logger.error(
              {
                scraper: scraper.getBaseUrl(),
                round,
                error: error instanceof Error ? error.message : String(error),
              },
              'Failed to scrape from scraper in round, will skip in next round'
            );
            // Mark as potentially exhausted, but keep state so it can retry next round
            // Could add retry logic here if needed
            state.hasMore = false; // Mark as done to avoid infinite retries
          }
          
          // Small delay between scrapers in the same round (to prevent server overload)
          if (i < scraperStates.length - 1) {
            await new Promise(resolve => setTimeout(resolve, 500)); // 500ms between scrapers
          }
        }
        
        // If no scraper has more data, we're done
        if (!hasMoreData) {
          this.logger.info(
            { 
              totalRounds: round,
              totalProperties: allProperties.length,
              scraperStats: scraperStates.map(s => ({
                scraper: s.scraper.getBaseUrl(),
                totalFetched: s.totalFetched,
                roundsProcessed: s.roundsProcessed
              }))
            },
            'All scrapers exhausted - round-robin complete'
          );
          break;
        }
        
        // Delay between rounds to prevent server overload
        if (round < MAX_ROUNDS) {
          await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_ROUNDS));
        }
      }
      
      if (round >= MAX_ROUNDS) {
        this.logger.warn(
          { rounds: round, totalProperties: allProperties.length },
          'Reached maximum rounds limit, stopping to prevent infinite loop'
        );
      }

      const properties = allProperties;

      this.logger.info(
        { propertiesFound: properties.length, scrapersUsed: this.scrapers.length },
        'Listing API scraped successfully from all scrapers'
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

