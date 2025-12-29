import type { IScraper } from '../../domain/interfaces/IScraper.js';
import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Property } from '../../domain/entities/Property.js';
import type { Logger } from 'pino';
import axios from 'axios';

/**
 * Step 2: Property Details Fetch (HTML Page)
 * 
 * Fetches HTML from property details URL, parses and extracts full property data,
 * updates the properties table, and updates queue status from draft to pending.
 */
export class FetchPropertyDetails {
  constructor(
    private readonly scrapers: IScraper[],
    private readonly propertyRepository: IPropertyRepository,
    private readonly queueRepository: IQueueRepository,
    private readonly logger: Logger
  ) {}

  async execute(propertyId: number): Promise<void> {
    this.logger.info({ propertyId }, 'Fetching property details');

    try {
      // Get the property
      const property = await this.propertyRepository.findById(propertyId);

      if (!property) {
        throw new Error(`Property with id ${propertyId} not found`);
      }

      // Get the queue entry
      const queue = await this.queueRepository.findByPropertyId(propertyId);

      if (!queue) {
        throw new Error(`Queue entry for property ${propertyId} not found`);
      }

      if (queue.status !== 'draft') {
        this.logger.warn(
          { propertyId, queueStatus: queue.status },
          'Queue entry is not in draft status, skipping'
        );
        return;
      }

      // Extract property details URL from otherData
      const propertyDetailsUrl = this.extractPropertyDetailsUrl(property);

      if (!propertyDetailsUrl) {
        throw new Error(
          `Property details URL not found in otherData for property ${propertyId}`
        );
      }

      // Find the appropriate scraper
      const scraper = this.findScraper(propertyDetailsUrl);

      if (!scraper) {
        throw new Error(`No scraper found for URL: ${propertyDetailsUrl}`);
      }

      // Fetch HTML from property details URL
      this.logger.debug({ propertyDetailsUrl }, 'Fetching HTML from property details URL');

      const html = await this.fetchHtml(propertyDetailsUrl);

      // Parse and extract full property data from HTML
      const fullPropertyData = await scraper.scrapePropertyDetailsFromHtml(
        html,
        propertyDetailsUrl
      );

      // Merge the full data with existing otherData
      const updatedOtherData = {
        ...property.otherData,
        ...fullPropertyData.otherData,
      };

      // Extract price from otherData if available
      let extractedPrice: number | undefined;
      if (updatedOtherData.price && typeof updatedOtherData.price === 'object') {
        extractedPrice = (updatedOtherData.price as any).amount;
      } else if (typeof updatedOtherData.price === 'number') {
        extractedPrice = updatedOtherData.price;
      }

      // Update the property with complete data
      await this.propertyRepository.update(propertyId, {
        title: fullPropertyData.title || property.title,
        description: fullPropertyData.description || property.description,
        price: extractedPrice || property.price,
        otherData: updatedOtherData,
      });

      // Update queue status from draft to pending
      await this.queueRepository.updateStatusByPropertyId(propertyId, 'pending');

      this.logger.info(
        { propertyId, propertyDetailsUrl },
        'Property details fetched and updated successfully'
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      this.logger.error(
        { propertyId, error: errorMessage },
        'Failed to fetch property details'
      );

      // Update queue status to error
      try {
        await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
          error: errorMessage,
          timestamp: new Date().toISOString(),
        });
      } catch (updateError) {
        this.logger.error(
          { propertyId, error: updateError },
          'Failed to update queue status to error'
        );
      }

      throw error;
    }
  }

  private extractPropertyDetailsUrl(property: Property): string | undefined {
    const otherData = property.otherData;

    // Try common property details URL field names
    if (typeof otherData === 'object' && otherData !== null) {
      return (
        (otherData as any).propertyDetailsUrl ||
        (otherData as any).detailsUrl ||
        (otherData as any).url ||
        (otherData as any).sourceUrl
      );
    }

    return undefined;
  }

  private async fetchHtml(url: string): Promise<string> {
    try {
      const response = await axios.get(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
        },
        timeout: 30000,
      });

      return response.data;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to fetch HTML from ${url}: ${errorMessage}`);
    }
  }

  private findScraper(url: string): IScraper | undefined {
    return this.scrapers.find((scraper) => scraper.supports(url));
  }
}

