import type { IScraper } from '../../domain/interfaces/IScraper.js';
import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Property } from '../../domain/entities/Property.js';
import type { Logger } from 'pino';
import { HttpClient } from '../../utils/http.js';
import { LocationIQService } from '../../utils/locationIQService.js';
import { AddressRepository } from '../../infrastructure/db/AddressRepository.js';

/**
 * Step 2: Property Details Fetch (HTML Page)
 * 
 * Fetches HTML from property details URL, parses and extracts full property data,
 * updates the properties table, and updates queue status from draft to pending.
 * Also enriches address data using LocationIQ if coordinates or address components are missing.
 */
export class FetchPropertyDetails {
  private readonly locationIQService: LocationIQService | null;
  private readonly httpClient: HttpClient;

  constructor(
    private readonly scrapers: IScraper[],
    private readonly propertyRepository: IPropertyRepository,
    private readonly queueRepository: IQueueRepository,
    private readonly logger: Logger
  ) {
    this.httpClient = new HttpClient(logger);
    // Initialize LocationIQ service if API key is provided
    const locationIQApiKey = process.env.LOCATIONIQ_API_KEY;
    if (locationIQApiKey && locationIQApiKey !== 'your-locationiq-api-key-here') {
      // Initialize address repository for caching
      const addressRepository = new AddressRepository(logger);
      
      this.locationIQService = new LocationIQService(
        locationIQApiKey,
        logger,
        addressRepository
      );
    } else {
      this.locationIQService = null;
    }
  }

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

      // Enrich address data using LocationIQ if needed
      await this.enrichAddressData(propertyId, updatedOtherData);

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
      // Use HttpClient which has built-in retry logic for 429 errors
      // It will automatically retry with exponential backoff for rate limiting
      const html = await this.httpClient.get(url);
      return html;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to fetch HTML from ${url}: ${errorMessage}`);
    }
  }

  private findScraper(url: string): IScraper | undefined {
    return this.scrapers.find((scraper) => scraper.supports(url));
  }

  /**
   * Enrich address data using LocationIQ if coordinates or address components are missing
   * Saves enriched data back to the property table
   */
  private async enrichAddressData(propertyId: number, otherData: Record<string, unknown>): Promise<void> {
    if (!this.locationIQService) {
      return;
    }

    const location = (otherData.location as Record<string, unknown>) || {};
    const sourceWebsite = (otherData.sourceWebsite as string) || 'unknown';

    // Extract address components
    let addressStr = (location.address as string) || '';
    let city = (location.city as string) || '';
    let zipCode = (location.zipCode as string) || '';
    let state = (location.state as string) || '';
    let country = (location.country as string) || '';

    // Extract coordinates
    let coordinates = location.coordinates as { lat?: number; lng?: number } | undefined;
    let lat = coordinates?.lat;
    let lng = coordinates?.lng;

    let needsUpdate = false;
    const updatedLocationData: Record<string, unknown> = {
      ...(location as Record<string, unknown>),
    };

    // Case 1: If we don't have coordinates but we have an address string, use LocationIQ forward geocoding
    // Only use LocationIQ in scrap-property-details command when coordinates are missing
    if ((lat === undefined || lng === undefined || isNaN(lat) || isNaN(lng)) && 
        addressStr && addressStr.trim() !== '' &&
        this.locationIQService) {
      this.logger.debug(
        { propertyId, address: addressStr, sourceWebsite },
        'Missing coordinates, using LocationIQ forward geocoding to get coordinates from address'
      );

      try {
        const searchResults = await this.locationIQService.search(addressStr, 1);
        
        if (searchResults.length > 0 && searchResults[0]) {
          const result = searchResults[0];
          const foundLat = parseFloat(result.lat);
          const foundLng = parseFloat(result.lon);
          
          if (!isNaN(foundLat) && !isNaN(foundLng)) {
            lat = foundLat;
            lng = foundLng;
            
            updatedLocationData.coordinates = { lat, lng };
            needsUpdate = true;
            
            this.logger.info(
              { propertyId, address: addressStr, lat, lng, sourceWebsite },
              'Successfully obtained coordinates from LocationIQ forward geocoding (cached for future use)'
            );
          } else {
            this.logger.warn(
              { propertyId, address: addressStr, result },
              'LocationIQ returned invalid coordinates'
            );
          }
        } else {
          this.logger.warn(
            { propertyId, address: addressStr },
            'LocationIQ search returned no results for address'
          );
        }
      } catch (error) {
        this.logger.error(
          { 
            propertyId, 
            address: addressStr,
            error: error instanceof Error ? error.message : String(error)
          },
          'Failed to get coordinates from LocationIQ forward geocoding'
        );
      }
    }

    // Case 2: If we have coordinates but missing address components, use LocationIQ reverse geocoding
    // Only use LocationIQ in scrap-property-details command when address components are missing
    const hasCoordinates = lat !== undefined && lng !== undefined && !isNaN(lat) && !isNaN(lng);
    const missingAddressComponents = (!city || city.trim() === '') || 
                                    (!state || state.trim() === '') || 
                                    (!zipCode || zipCode.trim() === '') ||
                                    (!country || country.trim() === '');

    // Only enrich if components are actually missing and LocationIQ service is available
    if (hasCoordinates && missingAddressComponents && lat !== undefined && lng !== undefined && this.locationIQService) {
      this.logger.debug(
        { 
          propertyId, 
          lat, 
          lng,
          fullAddress: addressStr,
          hasCity: !!city,
          hasState: !!state,
          hasZipCode: !!zipCode,
          hasCountry: !!country,
          sourceWebsite,
        },
        'Enriching address using LocationIQ reverse geocoding (has coordinates but missing components)'
      );

      try {
        const enrichedAddress = await this.locationIQService.reverseGeocode(lat, lng);
        
        if (enrichedAddress) {
          // Only fill in the missing components, keep the original full address string
          if (!city || city.trim() === '') {
            const newCity = enrichedAddress.city;
            if (newCity) {
              updatedLocationData.city = newCity;
              needsUpdate = true;
            }
          }
          if (!zipCode || zipCode.trim() === '') {
            const newZipCode = enrichedAddress.zipCode;
            if (newZipCode) {
              updatedLocationData.zipCode = newZipCode;
              needsUpdate = true;
            }
          }
          if (!state || state.trim() === '') {
            const newState = enrichedAddress.state;
            if (newState) {
              updatedLocationData.state = newState;
              needsUpdate = true;
            }
          }
          if (!country || country.trim() === '') {
            const newCountry = enrichedAddress.country || enrichedAddress.countryCode;
            if (newCountry) {
              updatedLocationData.country = newCountry;
              needsUpdate = true;
            }
          }

          this.logger.info(
            {
              propertyId,
              enriched: {
                street: addressStr,
                city: updatedLocationData.city || city,
                state: updatedLocationData.state || state,
                zipCode: updatedLocationData.zipCode || zipCode,
                country: updatedLocationData.country || country,
              },
              sourceWebsite,
            },
            'Address components enriched from LocationIQ (cached for future use)'
          );
        }
      } catch (error) {
        this.logger.error(
          { 
            propertyId, 
            lat, 
            lng,
            error: error instanceof Error ? error.message : String(error)
          },
          'Failed to enrich address from LocationIQ reverse geocoding'
        );
      }
    }

    // Save enriched data back to property table if any updates were made
    if (needsUpdate) {
      try {
        const updatedOtherData = {
          ...otherData,
          location: updatedLocationData,
        };
        
        await this.propertyRepository.update(propertyId, {
          otherData: updatedOtherData,
        });
        
        this.logger.info(
          { propertyId, sourceWebsite },
          'Successfully saved enriched address data to property table'
        );
      } catch (updateError) {
        this.logger.warn(
          {
            propertyId,
            error: updateError instanceof Error ? updateError.message : String(updateError),
          },
          'Failed to save enriched address data to property table'
        );
      }
    }
  }
}

