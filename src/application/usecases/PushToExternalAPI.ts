import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Property } from '../../domain/entities/Property.js';
import type { Logger } from 'pino';
import axios from 'axios';
import http from 'http';
import https from 'https';
import moment from 'moment';
import { normalizePropertyType } from '../../utils/propertyTypeMapper.js';
import type {
  ApartmentPayload,
  BulkImportPayload,
  AddressPayload,
  LocationPayload,
  PricingPayload,
  PropertyDetailsPayload,
  ImagePayload,
  AvailabilityPayload,
  ContactPayload,
} from '../../config/apiPayloadFormat.js';
import { API_PAYLOAD_DEFAULTS } from '../../config/apiPayloadFormat.js';
import { config } from '../../config/index.js';
import { LocationIQService } from '../../utils/locationIQService.js';
import { AddressRepository } from '../../infrastructure/db/AddressRepository.js';

/**
 * Step 3: External API Push
 * 
 * Reads records with pending status, sends fully processed property data
 * to external API in bulk import format, and updates queue status to done or error.
 */
export class PushToExternalAPI {
  private readonly locationIQService: LocationIQService | null;

  constructor(
    private readonly propertyRepository: IPropertyRepository,
    private readonly queueRepository: IQueueRepository,
    private readonly externalApiUrl: string,
    private readonly externalApiKey?: string,
    private readonly logger?: Logger
  ) {
    // Initialize LocationIQ service if API key is provided
    const locationIQApiKey = process.env.LOCATIONIQ_API_KEY;
    if (locationIQApiKey && locationIQApiKey !== 'your-locationiq-api-key-here') {
      // Initialize address repository for caching
      const addressRepository = new AddressRepository(logger || ({} as Logger));
      
      this.locationIQService = new LocationIQService(
        locationIQApiKey,
        logger,
        addressRepository
      );
      
      this.logger?.info('LocationIQ service initialized with address caching enabled');
    } else {
      this.locationIQService = null;
      this.logger?.warn(
        'LocationIQ API key not configured. Address enrichment from coordinates will be skipped.'
      );
    }
  }

  /**
   * Execute bulk import for multiple properties
   * @param propertyIds Array of property IDs to import
   * @returns Object with success count and failed property IDs
   */
  async executeBulk(propertyIds: number[]): Promise<{ success: number; failed: number[] }> {
    if (propertyIds.length === 0) {
      return { success: 0, failed: [] };
    }

    this.logger?.info(
      { count: propertyIds.length, propertyIds: propertyIds.slice(0, 10) }, // Log first 10 IDs for debugging
      'Pushing properties to external API (bulk import)'
    );

    const failed: number[] = [];
    const apartments: ApartmentPayload[] = [];

    // Fetch all properties and transform them
    for (const propertyId of propertyIds) {
      try {
        const property = await this.propertyRepository.findById(propertyId);
        if (!property) {
          this.logger?.warn({ propertyId }, 'Property not found');
          failed.push(propertyId);
          // Update queue status to error
          try {
            await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
              error: 'Property not found',
              timestamp: new Date().toISOString(),
            });
          } catch (updateError) {
            this.logger?.error(
              { propertyId, error: updateError },
              'Failed to update queue status to error'
            );
          }
          continue;
        }

        const queue = await this.queueRepository.findByPropertyId(propertyId);
        if (!queue || queue.status !== 'pending') {
          this.logger?.warn(
            { propertyId, queueStatus: queue?.status },
            'Queue entry is not in pending status, skipping'
          );
          // Don't add to failed here - it's just skipped (might already be processed)
          continue;
        }

        // console.log('property', JSON.stringify(property, null, 2));
        const apartment = await this.transformPropertyToApartment(property);
        // console.log('apartment', JSON.stringify(apartment, null, 2));
        if (apartment) {
          apartments.push(apartment);
        } else {
          const errorMessage = 'Failed to transform property to apartment format (missing required data)';
          this.logger?.warn({ propertyId }, errorMessage);
          failed.push(propertyId);
          // Update queue status to error
          try {
            await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
              error: errorMessage,
              timestamp: new Date().toISOString(),
            });
          } catch (updateError) {
            this.logger?.error(
              { propertyId, error: updateError },
              'Failed to update queue status to error'
            );
          }
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        this.logger?.error(
          { propertyId, error: errorMessage },
          'Failed to prepare property for bulk import'
        );
        failed.push(propertyId);
        // Update queue status to error
        try {
          await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
            error: errorMessage,
            timestamp: new Date().toISOString(),
          });
        } catch (updateError) {
          this.logger?.error(
            { propertyId, error: updateError },
            'Failed to update queue status to error'
          );
        }
      }
    }

    this.logger?.info(
      { 
        totalPropertyIds: propertyIds.length,
        validApartments: apartments.length,
        failedDuringTransformation: failed.length
      },
      'Prepared apartments for bulk import'
    );

    // console.log('apartments', JSON.stringify(apartments, null, 2));
    if (apartments.length === 0) {
      this.logger?.warn('No valid apartments to import');
      return { success: 0, failed: propertyIds };
    }

    // Send bulk import request
    try {
      const payload: BulkImportPayload = {
        apartments,
        downloadAssets: config.api.downloadAssets,
      };

      // Console log the main payload data - Always print, even if empty
      console.log('\n========== PUSH TO EXTERNAL API PAYLOAD ==========');
      console.log('Payload Summary:');
      console.log(`  - Total Apartments: ${payload.apartments.length}`);
      console.log(`  - Download Assets: ${payload.downloadAssets}`);
      console.log(`  - Valid Apartments: ${apartments.length}`);
      console.log(`  - Failed During Transformation: ${failed.length}`);
      console.log(`  - Total Requested: ${propertyIds.length}`);
      
      // Always print the complete payload
      // console.log('\n📦 Complete Payload JSON:');
      // console.log(JSON.stringify(payload, null, 2));
      
      console.log('==================================================\n');

      this.logger?.debug(
        { apartmentCount: apartments.length },
        'Sending bulk import request to external API'
      );

      // This will throw an error if the API call fails or returns an error
      // It may return partial success data for 207 status
      const apiResponse = await this.sendBulkImportToExternalAPI(payload);

      // Handle partial success (207 status)
      if (apiResponse && apiResponse.status === 207) {
        this.logger?.info(
          {
            successCount: apiResponse.success?.length || 0,
            failedCount: apiResponse.failed?.length || 0,
            total: apartments.length,
          },
          'Processing partial success response (207) from external API'
        );

        // Create a map of apartment index to property ID
        // apartments array corresponds to propertyIds (minus failed during transformation)
        const apartmentIndexToPropertyId = new Map<number, number>();
        let apartmentIndex = 0;
        for (const propertyId of propertyIds) {
          if (!failed.includes(propertyId)) {
            apartmentIndexToPropertyId.set(apartmentIndex, propertyId);
            apartmentIndex++;
          }
        }

        // Process successful items
        const successfulPropertyIds: number[] = [];
        if (apiResponse.success) {
          for (const successItem of apiResponse.success) {
            const propertyId = apartmentIndexToPropertyId.get(successItem.index);
            if (propertyId !== undefined) {
              successfulPropertyIds.push(propertyId);
            }
          }
        }

        // Process failed items
        const failedPropertyIds: number[] = [];
        if (apiResponse.failed) {
          for (const failedItem of apiResponse.failed) {
            const propertyId = apartmentIndexToPropertyId.get(failedItem.index);
            if (propertyId !== undefined) {
              failedPropertyIds.push(propertyId);
              // Add to failed list if not already there
              if (!failed.includes(propertyId)) {
                failed.push(propertyId);
              }
            }
          }
        }

        // Update queue statuses for successful items
        for (const propertyId of successfulPropertyIds) {
          try {
            await this.queueRepository.updateStatusByPropertyId(propertyId, 'done');
            this.logger?.debug({ propertyId }, 'Queue status updated to done (partial success)');
          } catch (error) {
            const updateError = error instanceof Error ? error.message : String(error);
            this.logger?.error(
              { propertyId, error: updateError },
              'Failed to update queue status to done after partial success'
            );
            if (!failed.includes(propertyId)) {
              failed.push(propertyId);
            }
          }
        }

        // Update queue statuses for failed items
        for (const failedItem of apiResponse.failed || []) {
          const propertyId = apartmentIndexToPropertyId.get(failedItem.index);
          if (propertyId !== undefined) {
            try {
              await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
                error: failedItem.error || 'Unknown error from external API',
                timestamp: new Date().toISOString(),
                index: failedItem.index,
              });
              this.logger?.debug(
                { propertyId, error: failedItem.error },
                'Queue status updated to error (partial success)'
              );
            } catch (error) {
              const updateError = error instanceof Error ? error.message : String(error);
              this.logger?.error(
                { propertyId, error: updateError },
                'Failed to update queue status to error after partial success'
              );
            }
          }
        }

        const finalSuccessful = successfulPropertyIds.filter((id) => !failed.includes(id));

        this.logger?.info(
          {
            success: finalSuccessful.length,
            failed: failed.length,
            total: propertyIds.length,
            partialSuccess: true,
          },
          'Bulk import completed with partial success (207)'
        );

        return { success: finalSuccessful.length, failed };
      }

      // Full success - update all non-failed entries to 'done'
      // Only update queue status to 'done' if API call was successful
      // If we reach here, the API call succeeded and data should be saved
      const successfulIds = propertyIds.filter((id) => !failed.includes(id));
      
      this.logger?.info(
        { 
          successfulCount: successfulIds.length, 
          failedCount: failed.length,
          totalRequested: propertyIds.length 
        },
        'API call successful, updating queue statuses to done'
      );

      for (const propertyId of successfulIds) {
        try {
          await this.queueRepository.updateStatusByPropertyId(propertyId, 'done');
          this.logger?.debug({ propertyId }, 'Queue status updated to done');
        } catch (error) {
          const updateError = error instanceof Error ? error.message : String(error);
          this.logger?.error(
            { 
              propertyId, 
              error: updateError,
              stack: error instanceof Error ? error.stack : undefined 
            },
            'Failed to update queue status to done after successful API call'
          );
          // Add to failed list since we couldn't update the status
          failed.push(propertyId);
        }
      }

      const finalSuccessful = successfulIds.filter((id) => !failed.includes(id));

      this.logger?.info(
        { 
          success: finalSuccessful.length, 
          failed: failed.length,
          total: propertyIds.length 
        },
        'Bulk import completed successfully'
      );

      return { success: finalSuccessful.length, failed };
    } catch (error) {
      // API call failed - update all non-failed entries to error status
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      const errorResponse = this.extractErrorResponse(error);

      this.logger?.error(
        { 
          error: errorMessage,
          stack: errorStack,
          apartmentCount: apartments.length,
          errorResponse,
          propertyIds: propertyIds.slice(0, 10), // Log first 10 for debugging
        },
        'Failed to send bulk import to external API - updating queue statuses to error'
      );

      // Update all queue entries that weren't already failed to error status
      const entriesToMarkAsError = propertyIds.filter((id) => !failed.includes(id));
      
      this.logger?.info(
        { count: entriesToMarkAsError.length },
        'Updating queue entries to error status after API failure'
      );

      for (const propertyId of entriesToMarkAsError) {
        try {
          await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
            error: errorMessage,
            errorResponse,
            timestamp: new Date().toISOString(),
            stack: errorStack,
          });
          this.logger?.debug({ propertyId }, 'Queue status updated to error after API failure');
        } catch (updateError) {
          const updateErrorMsg = updateError instanceof Error ? updateError.message : String(updateError);
          this.logger?.error(
            { 
              propertyId, 
              error: updateErrorMsg,
              stack: updateError instanceof Error ? updateError.stack : undefined,
              originalError: errorMessage 
            },
            'Failed to update queue status to error after API failure'
          );
        }
      }

      // Re-throw the error so callers can handle it
      throw error;
    }
  }

  /**
   * Execute single property import (for backward compatibility)
   * @param propertyId Property ID to import
   */
  async execute(propertyId: number): Promise<void> {
    const result = await this.executeBulk([propertyId]);
    if (result.failed.includes(propertyId)) {
      throw new Error(`Failed to import property ${propertyId}`);
    }
  }

  /**
   * Get valid date or default to scrapedAt date
   * Uses moment.js to validate dates. If date is invalid (e.g., "By agreement", "On request"), returns scrapedAt date.
   * @param dateValue - Date value to validate (can be string, Date, or unknown)
   * @param otherData - Property otherData object containing scrapedAt
   * @returns ISO date string (always returns a valid date string)
   */
  private getValidDateOrDefault(
    dateValue: unknown,
    otherData: Record<string, unknown>
  ): string {
    if (!dateValue) {
      return this.getScrapedAtDate(otherData);
    }

    let momentDate: moment.Moment | null = null;

    // Handle Date instance
    if (dateValue instanceof Date) {
      momentDate = moment(dateValue);
    }
    // Handle string
    else if (typeof dateValue === 'string') {
      momentDate = moment(dateValue);
    }

    // Validate the date
    if (momentDate && momentDate.isValid()) {
      return momentDate.utc().toISOString();
    }

    // If invalid, return scrapedAt date as default
    return this.getScrapedAtDate(otherData);
  }

  /**
   * Get scrapedAt date from otherData, or current date as fallback
   * @param otherData - Property otherData object
   * @returns ISO date string
   */
  private getScrapedAtDate(otherData: Record<string, unknown>): string {
    const scrapedAt = otherData.scrapedAt;
    
    if (scrapedAt) {
      if (scrapedAt instanceof Date) {
        const scrapedMoment = moment(scrapedAt);
        if (scrapedMoment.isValid()) {
          return scrapedMoment.utc().toISOString();
        }
      } else if (typeof scrapedAt === 'string') {
        const scrapedMoment = moment(scrapedAt);
        if (scrapedMoment.isValid()) {
          return scrapedMoment.utc().toISOString();
        }
      }
    }

    // Fallback to current date
    return moment().utc().toISOString();
  }

  /**
   * Transform Property entity to ApartmentPayload format
   * Always includes all keys, using empty strings or null for missing values
   * Uses LocationIQ API to enrich address data from coordinates when available
   */
  private async transformPropertyToApartment(property: Property): Promise<ApartmentPayload | null> {
    try {
      const otherData = property.otherData || {};
      const location = (otherData.location as Record<string, unknown>) || {};
      const price = (otherData.price as Record<string, unknown>) || {};
      const flatfoxData = (otherData.flatfoxData as Record<string, unknown>) || {};
      const images = (otherData.images as Array<{ url: string; alt?: string; caption?: string }>) || [];

      // Extract property URL (external_url)
      const propertyDetailsUrl = (otherData.propertyDetailsUrl as string) || '';

      // Extract address components from existing data first
      let addressStr = (location.address as string) || '';
      let city = (location.city as string) || '';
      let zipCode = (location.zipCode as string) || '';
      let state = (location.state as string) || (flatfoxData.state as string) || '';
      let country = (location.country as string) || API_PAYLOAD_DEFAULTS.address.country;
      
      // Source website to determine which scraper was used (needed for logging)
      const sourceWebsite = (otherData.sourceWebsite as string) || 'unknown';

      // Extract coordinates - check if we have them stored
      let coordinates = location.coordinates as { lat?: number; lng?: number } | undefined;
      let lat = coordinates?.lat;
      let lng = coordinates?.lng;

      // If we don't have coordinates but we have an address string, use LocationIQ to get coordinates
      // Only use LocationIQ in upload-scrap-properties command (not in scrap-properties listing scraping)
      // Only enrich if coordinates are missing
      if ((lat === undefined || lng === undefined || isNaN(lat) || isNaN(lng)) && 
          addressStr && addressStr.trim() !== '' && 
          this.locationIQService) {
        this.logger?.debug(
          { 
            propertyId: property.id, 
            address: addressStr,
            sourceWebsite 
          },
          'Missing coordinates, using LocationIQ forward geocoding to get coordinates from address'
        );

        try {
          // Use LocationIQ search to get coordinates from address
          // This will check cache first, so it only calls API once per unique address
          const searchResults = await this.locationIQService.search(addressStr, 1);
          
          if (searchResults.length > 0 && searchResults[0]) {
            const result = searchResults[0];
            const foundLat = parseFloat(result.lat);
            const foundLng = parseFloat(result.lon);
            
            if (!isNaN(foundLat) && !isNaN(foundLng)) {
              lat = foundLat;
              lng = foundLng;
              
              // Update coordinates in memory
              coordinates = { lat, lng };
              
              // Save coordinates back to property table in otherData.location.coordinates
              if (property.id) {
                try {
                  // Merge coordinates into existing otherData without losing other fields
                  const updatedOtherData = {
                    ...property.otherData,
                    location: {
                      ...(property.otherData.location as Record<string, unknown> || {}),
                      coordinates: { lat, lng },
                    },
                  };
                  
                  await this.propertyRepository.update(property.id, {
                    otherData: updatedOtherData,
                  });
                  
                  this.logger?.info(
                    { 
                      propertyId: property.id,
                      address: addressStr,
                      lat,
                      lng,
                      sourceWebsite
                    },
                    'Successfully obtained and saved coordinates from LocationIQ forward geocoding to property table (cached for future use)'
                  );
                } catch (updateError) {
                  this.logger?.warn(
                    { 
                      propertyId: property.id,
                      error: updateError instanceof Error ? updateError.message : String(updateError)
                    },
                    'Failed to save coordinates to property table, but continuing with in-memory coordinates'
                  );
                }
              }
            } else {
              this.logger?.warn(
                { propertyId: property.id, address: addressStr, result },
                'LocationIQ returned invalid coordinates'
              );
            }
          } else {
            this.logger?.warn(
              { propertyId: property.id, address: addressStr },
              'LocationIQ search returned no results for address'
            );
          }
        } catch (error) {
          this.logger?.error(
            { 
              propertyId: property.id, 
              address: addressStr,
              error: error instanceof Error ? error.message : String(error)
            },
            'Failed to get coordinates from LocationIQ forward geocoding'
          );
        }
      }

      // Build location coordinates (must have both lat and lng)
      let locationCoords: [number, number] | null = null;
      if (lat !== undefined && lng !== undefined && !isNaN(lat) && !isNaN(lng)) {
        locationCoords = [lng, lat]; // GeoJSON format: [longitude, latitude]
      }

      // If no coordinates after trying LocationIQ, we can't create a valid apartment
      if (!locationCoords) {
        this.logger?.warn(
          { 
            propertyId: property.id,
            hasAddress: !!addressStr,
            address: addressStr,
            sourceWebsite
          },
          'Property missing coordinates (even after LocationIQ attempt), cannot create apartment'
        );
        return null;
      }
      
      // Use LocationIQ ONLY when:
      // 1. We have a full address string (e.g., from Alloggiticino scraper)
      // 2. We have coordinates
      // 3. We're missing city, state, or zipCode components (not broken down)
      // 4. This is in upload-scrap-properties command (not in scrap-properties listing scraping)
      // This is mainly for Alloggiticino which provides full address but not separated fields
      const hasFullAddress = addressStr && addressStr.trim() !== '';
      const hasCoordinates = lat !== undefined && lng !== undefined && !isNaN(lat) && !isNaN(lng);
      const missingAddressComponents = (!city || city.trim() === '') || 
                                      (!state || state.trim() === '') || 
                                      (!zipCode || zipCode.trim() === '');
      const needsAddressEnrichment = hasFullAddress && hasCoordinates && missingAddressComponents;

      // Only use LocationIQ if address components are missing (not if all data exists)
      if (this.locationIQService && needsAddressEnrichment && lat !== undefined && lng !== undefined) {
        // TypeScript type guard: we know lat and lng are numbers here due to hasCoordinates check
        const validLat = lat;
        const validLng = lng;
        
        this.logger?.debug(
          { 
            propertyId: property.id, 
            lat: validLat, 
            lng: validLng,
            fullAddress: addressStr,
            hasCity: !!city,
            hasState: !!state,
            hasZipCode: !!zipCode,
            sourceWebsite,
          },
          'Enriching address using LocationIQ reverse geocoding (has full address but missing components)'
        );

        // LocationIQ will check cache first, so this will only call API once per unique coordinate
        const enrichedAddress = await this.locationIQService.reverseGeocode(validLat, validLng);
        
        if (enrichedAddress) {
          // Track if we updated any address components
          let addressUpdated = false;
          const updatedLocationData: Record<string, unknown> = {
            ...(location as Record<string, unknown>),
          };

          // Only fill in the missing components, keep the original full address string
          if (!city || city.trim() === '') {
            city = enrichedAddress.city || city;
            if (enrichedAddress.city) {
              updatedLocationData.city = enrichedAddress.city;
              addressUpdated = true;
            }
          }
          if (!zipCode || zipCode.trim() === '') {
            zipCode = enrichedAddress.zipCode || zipCode;
            if (enrichedAddress.zipCode) {
              updatedLocationData.zipCode = enrichedAddress.zipCode;
              addressUpdated = true;
            }
          }
          if (!state || state.trim() === '') {
            state = enrichedAddress.state || state;
            if (enrichedAddress.state) {
              updatedLocationData.state = enrichedAddress.state;
              addressUpdated = true;
            }
          }
          if (!country || country.trim() === '') {
            const newCountry = enrichedAddress.country || enrichedAddress.countryCode;
            country = newCountry || country;
            if (newCountry) {
              updatedLocationData.country = newCountry;
              addressUpdated = true;
            }
          }

          // Save enriched address components back to property table
          if (addressUpdated && property.id) {
            try {
              const updatedOtherData = {
                ...property.otherData,
                location: updatedLocationData,
              };
              
              await this.propertyRepository.update(property.id, {
                otherData: updatedOtherData,
              });
              
              this.logger?.info(
                {
                  propertyId: property.id,
                  enriched: {
                    street: addressStr, // Keep original full address
                    city,
                    state,
                    zipCode,
                    country,
                  },
                  sourceWebsite,
                },
                'Address components enriched from LocationIQ and saved to property table (cached for future use)'
              );
            } catch (updateError) {
              this.logger?.warn(
                {
                  propertyId: property.id,
                  error: updateError instanceof Error ? updateError.message : String(updateError),
                },
                'Failed to save enriched address components to property table, but continuing with in-memory data'
              );
            }
          } else {
            this.logger?.info(
              {
                propertyId: property.id,
                enriched: {
                  street: addressStr, // Keep original full address
                  city,
                  state,
                  zipCode,
                  country,
                },
                sourceWebsite,
              },
              'Address components enriched from LocationIQ (cached for future use)'
            );
          }
        } else {
          this.logger?.warn(
            { 
              propertyId: property.id, 
              lat, 
              lng,
              fullAddress: addressStr,
              sourceWebsite,
            },
            'LocationIQ reverse geocoding failed, using existing address data'
          );
        }
      } else if (hasFullAddress && !hasCoordinates) {
        this.logger?.debug(
          { propertyId: property.id, fullAddress: addressStr, sourceWebsite },
          'Skipping LocationIQ enrichment: has full address but no coordinates'
        );
      } else if (!hasFullAddress && hasCoordinates) {
        this.logger?.debug(
          { propertyId: property.id, lat, lng, sourceWebsite },
          'Skipping LocationIQ enrichment: has coordinates but no full address string'
        );
      } else if (!missingAddressComponents) {
        this.logger?.debug(
          { propertyId: property.id, city, state, zipCode, sourceWebsite },
          'Skipping LocationIQ enrichment: all address components already available'
        );
      }
      
      // Parse street from address if it contains comma
      let street = addressStr;
      if (addressStr.includes(',')) {
        street = addressStr.split(',')[0].trim();
      }

      // Extract pricing with currency and utilities
      // Rent is required by the API, so we must have a valid positive number
      let rent: number | null = null;
      
      // Try to extract rent from various sources, in order of preference
      if (price.amount !== null && price.amount !== undefined && typeof price.amount === 'number' && !isNaN(price.amount) && price.amount > 0) {
        rent = price.amount;
      } else if (price.rentGross !== null && price.rentGross !== undefined && typeof price.rentGross === 'number' && !isNaN(price.rentGross) && price.rentGross > 0) {
        rent = price.rentGross;
      } else if (price.rentNet !== null && price.rentNet !== undefined && typeof price.rentNet === 'number' && !isNaN(price.rentNet) && price.rentNet > 0) {
        rent = price.rentNet;
      } else if (property.price !== null && property.price !== undefined && typeof property.price === 'number' && !isNaN(property.price) && property.price > 0) {
        rent = property.price;
      }
      
      // If rent is still null or invalid, skip this property (API requires non-null positive rent)
      if (rent === null || rent === undefined || isNaN(rent) || rent <= 0) {
        this.logger?.warn(
          { 
            propertyId: property.id,
            priceData: price,
            propertyPrice: property.price,
            extractedRent: rent
          },
          'Skipping property: rent is required but not available or invalid'
        );
        return null;
      }
      
      const deposit = (price.deposit as number) || null;
      const utilities = (price.utilities as number) || null;
      // Extract currency from price object or use default
      const currency = (price.currency as string) || 
                       API_PAYLOAD_DEFAULTS.pricing.currency;

      // Extract property details
      // Keep decimal rooms (e.g., 4.5) for accuracy
      let bedrooms: number | null = null;
      if ((otherData.rooms as number) !== undefined) {
        bedrooms = otherData.rooms as number; // Keep decimal value (4.5, not rounded to 5)
      } else if ((otherData.numberOfRooms as number) !== undefined) {
        bedrooms = otherData.numberOfRooms as number;
      } else if ((flatfoxData.numberOfRooms as number) !== undefined) {
        bedrooms = flatfoxData.numberOfRooms as number;
      }

      let bathrooms: number | null = null;
      if ((otherData.baths as number) !== undefined) {
        bathrooms = Math.round(otherData.baths as number);
      } else if (bedrooms !== null && bedrooms > 0) {
        bathrooms = 1;
      } else {
        bathrooms = 0;
      }

      // Source website already declared above - use it
      const isFlatfox = sourceWebsite.includes('flatfox');
      
      // Extract important data from scrapers
      const sourcePropertyId = isFlatfox 
        ? (flatfoxData.pk as number | undefined) 
        : (otherData.propertyId as string | number | undefined) || null;
      
      const floor = isFlatfox 
        ? (flatfoxData.floor as number) 
        : (otherData.floor as number) || null;
      
      const yearBuilt = isFlatfox 
        ? (flatfoxData.yearBuilt as number) 
        : (otherData.yearBuilt as number) || null;
      
      // Extract yearRenovated from both scrapers
      // Flatfox: yearRenovated in flatfoxData, Alloggiticino: renovationYear in propertyDetails or yearRenovated in otherData
      const propertyDetailsData = otherData.propertyDetails as Record<string, unknown> | undefined;
      const yearRenovated = isFlatfox 
        ? (flatfoxData.yearRenovated as number) 
        : (propertyDetailsData?.renovationYear as number) ||
          (otherData.yearRenovated as number) ||
          null;
      
      // Extract square footage and convert from m² to sqft if needed
      // Flatfox data is typically in m², other scrapers might be in m² or sqft
      let squareFootage: number | null = null;
      
      if (isFlatfox) {
        // Flatfox data is in m², convert to sqft (1 m² = 10.764 sqft)
        const areaM2 = (flatfoxData.surfaceLiving as number) || 
                      (flatfoxData.surfaceUsable as number) || 
                      (flatfoxData.livingspace as number);
        if (areaM2) {
          squareFootage = Math.round(areaM2 * 10.764); // Convert m² to sqft
        }
      } else {
        // Check if size is in m² or sqft
        const size = (otherData.size as number) || null;
        const sizeUnit = (otherData.sizeUnit as string)?.toLowerCase() || 
                        (otherData.areaUnit as string)?.toLowerCase() || '';
        
        if (size) {
          // Check if unit indicates m²/m2/square meter or sqft/square feet
          if (sizeUnit.includes('m²') || sizeUnit.includes('m2') || 
              sizeUnit.includes('meter') || sizeUnit.includes('metre') ||
              (!sizeUnit && (otherData.area || otherData.size))) {
            // Data is in m², convert to sqft
            squareFootage = Math.round(size * 10.764);
          } else if (sizeUnit.includes('sqft') || sizeUnit.includes('sq ft') || 
                     sizeUnit.includes('square feet') || sizeUnit.includes('foot')) {
            // Data is already in sqft
            squareFootage = Math.round(size);
          } else {
            // No unit specified, assume m² (common in European scrapers) and convert
            squareFootage = Math.round(size * 10.764);
          }
        }
      }
      
      const reference = isFlatfox 
        ? (flatfoxData.reference as string) 
        : null;

      // Extract amenities - convert to array of strings
      let amenities: string[] = [];
      if (otherData.amenities) {
        if (Array.isArray(otherData.amenities)) {
          amenities = otherData.amenities as string[];
        } else if (typeof otherData.amenities === 'object') {
          // If it's an object (like from Alloggiticino), convert to array
          const amenityObj = otherData.amenities as Record<string, unknown>;
          amenities = Object.entries(amenityObj)
            .filter(([_, value]) => value !== null && value !== undefined && value !== '')
            .map(([key, value]) => `${key}: ${value}`)
            .filter(Boolean);
        }
      }

      // Extract parking, petFriendly, furnished from various sources
      // Default to false if no data found (not null)
      let parking: boolean = false;
      if (otherData.parking !== undefined) {
        parking = Boolean(otherData.parking);
      } else if (flatfoxData.parking !== undefined) {
        parking = Boolean(flatfoxData.parking);
      } else if (typeof otherData.parking === 'string') {
        const parkingStr = (otherData.parking as string).toLowerCase();
        parking = parkingStr.includes('yes') || parkingStr.includes('true') || parkingStr.includes('parking');
      }

      let petFriendly: boolean = false;
      if (otherData.petFriendly !== undefined) {
        petFriendly = Boolean(otherData.petFriendly);
      } else if (flatfoxData.petFriendly !== undefined) {
        petFriendly = Boolean(flatfoxData.petFriendly);
      } else if (typeof otherData.petFriendly === 'string') {
        const petStr = (otherData.petFriendly as string).toLowerCase();
        petFriendly = petStr.includes('yes') || petStr.includes('true') || petStr.includes('pet');
      }

      let furnished: boolean = false;
      if (otherData.furnished !== undefined) {
        furnished = Boolean(otherData.furnished);
      } else if (flatfoxData.furnished !== undefined) {
        furnished = Boolean(flatfoxData.furnished);
      } else if (typeof otherData.furnished === 'string') {
        const furnishedStr = (otherData.furnished as string).toLowerCase();
        furnished = furnishedStr.includes('yes') || furnishedStr.includes('true') || furnishedStr.includes('furnished');
      }

      // Extract contact information
      const contact: ContactPayload = API_PAYLOAD_DEFAULTS.contact;
      if (otherData.contact) {
        const contactData = otherData.contact as Record<string, unknown>;
        if (contactData.name) contact.name = String(contactData.name);
        if (contactData.phone) contact.phone = String(contactData.phone);
        if (contactData.email) contact.email = String(contactData.email);
      }
      // Also check flatfoxData for contact
      if (flatfoxData.contact) {
        const contactData = flatfoxData.contact as Record<string, unknown>;
        if (contactData.name && !contact.name) contact.name = String(contactData.name);
        if (contactData.phone && !contact.phone) contact.phone = String(contactData.phone);
        if (contactData.email && !contact.email) contact.email = String(contactData.email);
      }
      // Check for advertiser info (Flatfox)
      if (flatfoxData.advertiserInfo) {
        const advertiser = flatfoxData.advertiserInfo as Record<string, unknown>;
        if (advertiser.name && !contact.name) contact.name = String(advertiser.name);
        if (advertiser.phone && !contact.phone) contact.phone = String(advertiser.phone);
        if (advertiser.email && !contact.email) contact.email = String(advertiser.email);
      }

      // Extract availability information
      const availability: AvailabilityPayload = {
        status: API_PAYLOAD_DEFAULTS.availability.status,
        availableFrom: null,
        leaseTerm: null,
      };
      if (otherData.availability) {
        const availData = otherData.availability as Record<string, unknown>;
        if (availData.status) availability.status = String(availData.status);
        if (availData.availableFrom) {
          availability.availableFrom = this.getValidDateOrDefault(availData.availableFrom, otherData);
        }
        if (availData.leaseTerm) {
          // Format leaseTerm as "X month/months"
          availability.leaseTerm = this.formatLeaseTerm(availData.leaseTerm);
        }
      }
      
      // If availableFrom is not set, check propertyDetails.availableFrom or availableDate first
      if (!availability.availableFrom) {
        const propertyDetailsData = otherData.propertyDetails as Record<string, unknown> | undefined;
        const availableFromDate = propertyDetailsData?.availableFrom || 
                                 propertyDetailsData?.availableDate ||
                                 otherData.availableFrom ||
                                 otherData.availableDate;
        
        if (availableFromDate) {
          availability.availableFrom = this.getValidDateOrDefault(availableFromDate, otherData);
        }
      }
      
      // If still not set, use postedDate as availableFrom (when property was posted)
      if (!availability.availableFrom && otherData.postedDate) {
        availability.availableFrom = this.getValidDateOrDefault(otherData.postedDate, otherData);
      }
      
      // Check property status
      if (property.status) {
        const statusLower = property.status.toLowerCase();
        if (statusLower.includes('available') || statusLower === 'active') {
          availability.status = 'available';
        } else if (statusLower.includes('rented') || statusLower.includes('sold')) {
          availability.status = 'rented';
        } else if (statusLower.includes('unavailable')) {
          availability.status = 'unavailable';
        }
      }
      
      // Final check: If availableFrom is not a valid date (e.g., "By agreement", "Immediately", etc.), replace with scrapedAt date
      if (availability.availableFrom) {
        availability.availableFrom = this.getValidDateOrDefault(availability.availableFrom, otherData);
      }
      
      // If status is 'available' (rental) and leaseTerm is not set, check if we have monthly rent data
      // If we have monthly rent, default leaseTerm to "1 month"
      if (availability.status === 'available' && !availability.leaseTerm) {
        // Check if we have monthly rent data in propertyDetails or otherData
        const hasMonthlyRent = propertyDetailsData?.monthlyRent || 
                              propertyDetailsData?.netRent ||
                              (rent !== null && rent > 0);
        
        if (hasMonthlyRent) {
          availability.leaseTerm = '1 month';
        }
      }
      
      // Also check if leaseTerm is in propertyDetails and format it
      if (!availability.leaseTerm && propertyDetailsData?.leaseTerm) {
        availability.leaseTerm = this.formatLeaseTerm(propertyDetailsData.leaseTerm);
      }

      // Generate tags array from various sources
      const tags: string[] = [];
      if (city) tags.push(city.toLowerCase());
      if (state) tags.push(state.toLowerCase());
      // Add property type as tag
      const propertyType = normalizePropertyType(
        (otherData.propertyType as string) || 
        (flatfoxData.propertyType as string)
      );
      if (propertyType) tags.push(propertyType.toLowerCase());
      // Add features as tags
      if (parking === true) tags.push('parking');
      if (petFriendly === true) tags.push('pet-friendly');
      if (furnished === true) tags.push('furnished');

      // Transform images
      const transformedImages: ImagePayload[] = images.length > 0
        ? images.map((img, index) => ({
            url: img.url || '',
            caption: img.alt || img.caption || '',
            isPrimary: index === 0,
          }))
        : [];

      // Build the complete payload
      const address: AddressPayload = {
        street: street || '',
        city: city || '',
        state: state || '',
        zipCode: zipCode || '',
        country: country,
      };

      const locationPayload: LocationPayload = {
        type: 'Point',
        coordinates: locationCoords,
      };

      const pricing: PricingPayload = {
        rent: Math.round(rent), // rent is guaranteed to be non-null at this point
        deposit: deposit !== null ? Math.round(deposit) : null,
        utilities: utilities !== null ? Math.round(utilities) : null,
        currency: currency,
      };

      const propertyDetails: PropertyDetailsPayload = {
        bedrooms: bedrooms !== null ? bedrooms : null,
        bathrooms: bathrooms !== null ? bathrooms : 0,
        squareFootage: squareFootage !== null ? Math.round(squareFootage) : null,
        propertyType: propertyType || 'apartment',
        yearBuilt: yearBuilt !== null ? yearBuilt : null,
        yearRenovated: yearRenovated !== null && yearRenovated > 0 ? yearRenovated : null,
        floor: floor !== null ? floor : undefined,
        parking: parking,
        petFriendly: petFriendly,
        furnished: furnished,
        propertyId: sourcePropertyId !== null ? String(sourcePropertyId) : undefined,
        reference: reference || undefined,
      };

      return {
        title: property.title || '',
        description: property.description || '',
        address,
        location: locationPayload,
        pricing,
        propertyDetails,
        amenities,
        images: transformedImages,
        availability,
        contact,
        tags,
        external_url: propertyDetailsUrl,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      this.logger?.error(
        { 
          propertyId: property.id, 
          error: errorMessage,
          stack: errorStack 
        },
        'Failed to transform property to apartment format'
      );
      return null;
    }
  }

  /**
   * Make API call with retry logic for connection errors (ETIMEDOUT, ECONNREFUSED, etc.)
   */
  private async makeApiCallWithRetry(
    apiCall: () => Promise<any>,
    maxRetries: number = 3,
    initialDelay: number = 2000
  ): Promise<any> {
    let lastError: Error | null = null;
    
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        return await apiCall();
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        // Check if it's a connection/network error that should be retried
        const shouldRetry = axios.isAxiosError(error) && (
          error.code === 'ETIMEDOUT' ||
          error.code === 'ECONNREFUSED' ||
          error.code === 'ENOTFOUND' ||
          error.code === 'ECONNRESET' ||
          error.code === 'ETIMEDOUT' ||
          (error.response?.status && error.response.status >= 500) // Retry on server errors
        );
        
        if (shouldRetry && attempt < maxRetries - 1) {
          // Exponential backoff: 2s, 4s, 8s
          const delay = initialDelay * Math.pow(2, attempt);
          
          this.logger?.warn(
            {
              attempt: attempt + 1,
              maxRetries,
              delay,
              errorCode: axios.isAxiosError(error) ? error.code : undefined,
              errorMessage: lastError.message,
            },
            'Connection error occurred, retrying after delay'
          );
          
          // Wait before retry
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        
        // For other errors or last attempt, throw
        throw error;
      }
    }
    
    // All retries failed
    throw lastError || new Error('API call failed after all retries');
  }

  private async sendBulkImportToExternalAPI(payload: BulkImportPayload): Promise<{
    status: number;
    success?: Array<{ index: number; id: string; title: string }>;
    failed?: Array<{ index: number; data: unknown; error: string }>;
    responseData?: unknown;
  } | void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.externalApiKey) {
      // Use x-api-key header for API key authentication (matches backend apiKeyMiddleware)
      const apiKeyHeaderName = process.env.EXTERNAL_API_KEY_NAME || 'x-api-key';
      headers[apiKeyHeaderName] = this.externalApiKey;
    }

    // Calculate dynamic timeout based on payload size (minimum 60s, add 10s per apartment)
    // This ensures larger batches have adequate time to complete
    // Declared outside try block so it's accessible in catch block for error messages
    const dynamicTimeout = Math.max(
      config.api.timeout,
      60000 + (payload.apartments.length * 10000)
    );

    try {
      // Console log the payload being sent to API
      console.log('\n========== SENDING TO EXTERNAL API ==========');
      console.log(`🌐 API URL: ${this.externalApiUrl}`);
      console.log(`📦 Apartments Count: ${payload.apartments.length}`);
      console.log(`⏱️  Timeout: ${Math.round(dynamicTimeout / 1000)}s (${dynamicTimeout}ms)`);
      console.log(`📥 Download Assets: ${payload.downloadAssets}`);
      
      if (payload.apartments.length > 0) {
        console.log('\n📋 Complete Payload Being Sent to API:');
        // console.log(JSON.stringify(payload, null, 2));
        
        console.log('\n🏠 First Apartment Full Details:');
        console.log(JSON.stringify(payload.apartments[0], null, 2));
      } else {
        console.log('\n⚠️  WARNING: Empty payload - no apartments to send!');
        // console.log('Payload structure:', JSON.stringify(payload, null, 2));
      }
      console.log('=============================================\n');

      this.logger?.info(
        {
          url: this.externalApiUrl,
          apartmentCount: payload.apartments.length,
          timeout: dynamicTimeout,
          timeoutSeconds: Math.round(dynamicTimeout / 1000),
        },
        'Sending bulk import request to external API'
      );

      // Use retry logic for connection errors
      const response = await this.makeApiCallWithRetry(async () => {
        return await axios.post(this.externalApiUrl, payload, {
          headers,
          timeout: dynamicTimeout,
          validateStatus: (status) => status < 500, // Don't throw on 4xx, we'll handle it
          // Add connection timeout configuration (30 seconds)
          httpAgent: new http.Agent({ 
            timeout: 30000, // 30s connection timeout
            keepAlive: true 
          }),
          httpsAgent: new https.Agent({ 
            timeout: 30000, // 30s connection timeout
            keepAlive: true 
          }),
        });
      });

      // Check HTTP status code
      // 207 Multi-Status indicates partial success - we'll handle it specially
      const isPartialSuccess = response.status === 207;
      
      if (response.status < 200 || (response.status >= 300 && !isPartialSuccess)) {
        const errorMessage = `External API returned error status ${response.status}: ${JSON.stringify(response.data)}`;
        this.logger?.error(
          {
            status: response.status,
            statusText: response.statusText,
            responseData: response.data,
            responseHeaders: response.headers,
            apartmentCount: payload.apartments.length,
          },
          errorMessage
        );
        throw new Error(errorMessage);
      }

      // Validate response body for errors even when status is 200
      // Check common error patterns in response
      const responseData = response.data || {};
      
      // Handle 207 Multi-Status (partial success) - MUST check this FIRST before error detection
      // A 207 response can have success:false in the body but still be a valid partial success
      if (isPartialSuccess) {
        // Check if response has the partial success data structure
        const partialData = responseData.data;
        if (partialData && (Array.isArray(partialData.success) || Array.isArray(partialData.failed))) {
          const successItems = partialData.success || [];
          const failedItems = partialData.failed || [];
          
          this.logger?.info(
            {
              status: response.status,
              total: partialData.total || payload.apartments.length,
              successCount: successItems.length,
              failedCount: failedItems.length,
              message: responseData.message,
            },
            'Received partial success response (207) from external API'
          );
          
          // Return the partial success data so executeBulk can process it
          return {
            status: 207,
            success: successItems,
            failed: failedItems,
            responseData,
          };
        }
        // If 207 but no partial success structure, log warning but don't treat as error
        this.logger?.warn(
          {
            status: response.status,
            responseData,
          },
          'Received 207 status but response does not have expected partial success structure'
        );
      }
      
      // Only check for errors if NOT a 207 partial success
      // For 207, we've already handled it above
      const hasError = !isPartialSuccess && (
        (responseData.error && typeof responseData.error === 'string') ||
        (responseData.errors && Array.isArray(responseData.errors) && responseData.errors.length > 0) ||
        (responseData.success === false) ||
        (responseData.status === 'error') ||
        (responseData.message && typeof responseData.message === 'string' && responseData.message.toLowerCase().includes('error'))
      );

      if (hasError) {
        const errorMessage = `External API returned error in response body: ${JSON.stringify(responseData)}`;
        this.logger?.error(
          {
            status: response.status,
            responseData,
            apartmentCount: payload.apartments.length,
          },
          errorMessage
        );
        throw new Error(errorMessage);
      }

      // Verify success indicators if present
      const hasSuccess = 
        responseData.success === true ||
        responseData.status === 'success' ||
        (responseData.message && typeof responseData.message === 'string' && responseData.message.toLowerCase().includes('success')) ||
        responseData.data !== undefined;

      // Log response details for debugging
      this.logger?.info(
        {
          status: response.status,
          responseData,
          apartmentCount: payload.apartments.length,
          hasSuccess,
        },
        'Bulk import API call completed'
      );

      // If we have explicit success indicators and they're not present, warn but don't fail
      // (some APIs might not return success indicators)
      if (responseData.success !== undefined && !hasSuccess) {
        this.logger?.warn(
          {
            status: response.status,
            responseData,
            apartmentCount: payload.apartments.length,
          },
          'External API response does not indicate explicit success, but HTTP status was 2xx'
        );
      }
    } catch (error) {
      // Enhanced error logging with full details
      if (axios.isAxiosError(error)) {
        const errorDetails: Record<string, unknown> = {
          message: error.message,
          code: error.code,
          apartmentCount: payload.apartments.length,
        };

        if (error.response) {
          errorDetails.status = error.response.status;
          errorDetails.statusText = error.response.statusText;
          errorDetails.responseData = error.response.data;
          errorDetails.responseHeaders = error.response.headers;
        } else if (error.request) {
          errorDetails.requestMade = true;
          errorDetails.noResponse = true;
        }

        if (error.stack) {
          errorDetails.stack = error.stack;
        }

        this.logger?.error(
          errorDetails,
          'Failed to send bulk import to external API (axios error)'
        );

        // Provide detailed error messages based on error type
        let errorMessage: string;
        
        if (error.response) {
          errorMessage = `Status ${error.response.status}: ${JSON.stringify(error.response.data)}`;
        } else if (error.code === 'ECONNABORTED') {
          errorMessage = `Request timeout after ${Math.round(dynamicTimeout / 1000)}s (${dynamicTimeout}ms): ${error.message}. Consider increasing API_TIMEOUT environment variable (current: ${config.api.timeout}ms) or check external API performance.`;
        } else if (error.code === 'ETIMEDOUT') {
          errorMessage = `Connection timeout: Unable to connect to external API at ${this.externalApiUrl}. This could be due to network issues, firewall blocking, or the API server being unreachable. Error: ${error.message}`;
        } else if (error.code === 'ECONNREFUSED') {
          errorMessage = `Connection refused: External API at ${this.externalApiUrl} refused the connection. The API server may be down or not accepting connections. Error: ${error.message}`;
        } else if (error.code === 'ENOTFOUND') {
          errorMessage = `DNS lookup failed: Unable to resolve hostname for ${this.externalApiUrl}. Check your network connection and DNS settings. Error: ${error.message}`;
        } else if (error.code === 'ECONNRESET') {
          errorMessage = `Connection reset: Connection to ${this.externalApiUrl} was reset by the server. This may be temporary. Error: ${error.message}`;
        } else {
          errorMessage = error.message || 'Unknown error occurred';
        }
        
        throw new Error(`Failed to send bulk import to external API: ${errorMessage}`);
      }

      // For non-axios errors, log with full details
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      
      this.logger?.error(
        {
          error: errorMessage,
          stack: errorStack,
          apartmentCount: payload.apartments.length,
          errorType: error?.constructor?.name,
        },
        'Failed to send bulk import to external API (unknown error)'
      );

      throw error;
    }
  }

  /**
   * Format lease term to "X month/months" format
   * Handles various input formats: numbers, strings like "12 months", "1 year", "365 days", etc.
   */
  private formatLeaseTerm(leaseTerm: unknown): string | null {
    if (leaseTerm === null || leaseTerm === undefined) {
      return null;
    }

    let months: number | null = null;

    // If it's already in "X month/months" format, try to extract
    if (typeof leaseTerm === 'string') {
      const str = leaseTerm.trim().toLowerCase();
      
      // Check if it's already in the correct format
      const monthMatch = str.match(/^(\d+)\s*(?:month|months|mese|mesi)$/);
      if (monthMatch) {
        months = parseInt(monthMatch[1], 10);
      }
      // Check for years and convert to months
      else {
        const yearMatch = str.match(/^(\d+(?:\.\d+)?)\s*(?:year|years|anno|anni)$/);
        if (yearMatch) {
          months = Math.round(parseFloat(yearMatch[1]) * 12);
        }
        // Check for days and convert to months (approximate: 30 days = 1 month)
        else {
          const dayMatch = str.match(/^(\d+)\s*(?:day|days|giorno|giorni)$/);
          if (dayMatch) {
            months = Math.round(parseInt(dayMatch[1], 10) / 30);
          }
          // Check if it's just a number (assume months)
          else {
            const numMatch = str.match(/^(\d+(?:\.\d+)?)$/);
            if (numMatch) {
              months = Math.round(parseFloat(numMatch[1]));
            }
          }
        }
      }
    }
    // If it's a number, assume it's months
    else if (typeof leaseTerm === 'number') {
      months = Math.round(leaseTerm);
    }
    // If it's a boolean, convert to null
    else if (typeof leaseTerm === 'boolean') {
      return null;
    }

    // Format as "X month" or "X months"
    if (months !== null && !isNaN(months) && months > 0) {
      return months === 1 ? '1 month' : `${months} months`;
    }

    return null;
  }

  private extractErrorResponse(error: unknown): unknown {
    if (axios.isAxiosError(error) && error.response) {
      return {
        status: error.response.status,
        data: error.response.data,
        headers: error.response.headers,
      };
    }
    return null;
  }
}

