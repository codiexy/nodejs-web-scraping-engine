import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Property } from '../../domain/entities/Property.js';
import type { Logger } from 'pino';
import axios from 'axios';
import { normalizePropertyType } from '../../utils/propertyTypeMapper.js';

interface ApartmentPayload {
  title: string;
  description: string; // Always present, empty string if missing
  address: {
    street: string; // Always present, empty string if missing
    city: string; // Always present, empty string if missing
    state: string; // Always present, empty string if missing
    zipCode: string; // Always present, empty string if missing
  };
  location: {
    type: 'Point';
    coordinates: [number, number]; // [longitude, latitude]
  };
  pricing: {
    rent: number | null; // Always present, null if missing
    deposit: number | null; // Always present, null if missing
  };
  propertyDetails: {
    bedrooms: number | null; // Always present, null if missing
    bathrooms: number | null; // Always present, null if missing
    propertyType: string; // Always present, empty string if missing
    // Additional important fields from scrapers
    propertyId?: string | number; // Property ID from scraper (Flatfox pk or Alloggiticino propertyId)
    floor?: number | null; // Floor number
    yearBuilt?: number | null; // Year built
    yearRenovated?: number | null; // Year renovated
    squareFootage?: number | null; // Square footage (surfaceLiving, surfaceUsable, or size)
    reference?: string; // Reference number (Flatfox)
  };
  // Additional metadata from scrapers
  metadata?: Record<string, unknown>; // Flexible metadata object with scraper-specific data
  images: Array<{
    url: string; // Always present, empty string if missing
    caption: string; // Always present, empty string if missing
    isPrimary: boolean; // Always present
  }>;
}

interface BulkImportPayload {
  apartments: ApartmentPayload[];
  downloadAssets: boolean;
}

/**
 * Step 3: External API Push
 * 
 * Reads records with pending status, sends fully processed property data
 * to external API in bulk import format, and updates queue status to done or error.
 */
export class PushToExternalAPI {
  constructor(
    private readonly propertyRepository: IPropertyRepository,
    private readonly queueRepository: IQueueRepository,
    private readonly externalApiUrl: string,
    private readonly externalApiKey?: string,
    private readonly logger?: Logger
  ) {}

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

        const apartment = this.transformPropertyToApartment(property);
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

    if (apartments.length === 0) {
      this.logger?.warn('No valid apartments to import');
      return { success: 0, failed: propertyIds };
    }

    // Send bulk import request
    try {
      const payload: BulkImportPayload = {
        apartments,
        downloadAssets: false,
      };

      this.logger?.debug(
        { apartmentCount: apartments.length },
        'Sending bulk import request to external API'
      );

      await this.sendBulkImportToExternalAPI(payload);

      // Update all successful queue entries to done
      const successfulIds = propertyIds.filter((id) => !failed.includes(id));
      for (const propertyId of successfulIds) {
        try {
          await this.queueRepository.updateStatusByPropertyId(propertyId, 'done');
          this.logger?.debug({ propertyId }, 'Queue status updated to done');
        } catch (error) {
          this.logger?.error(
            { propertyId, error },
            'Failed to update queue status to done'
          );
        }
      }

      this.logger?.info(
        { success: successfulIds.length, failed: failed.length },
        'Bulk import completed'
      );

      return { success: successfulIds.length, failed };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      this.logger?.error(
        { error: errorMessage, apartmentCount: apartments.length },
        'Failed to send bulk import to external API'
      );

      // Update all queue entries to error
      const errorResponse = this.extractErrorResponse(error);
      for (const propertyId of propertyIds) {
        if (!failed.includes(propertyId)) {
          try {
            await this.queueRepository.updateStatusByPropertyId(propertyId, 'error', {
              error: errorMessage,
              errorResponse,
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
   * Transform Property entity to ApartmentPayload format
   * Always includes all keys, using empty strings or null for missing values
   */
  private transformPropertyToApartment(property: Property): ApartmentPayload | null {
    try {
      const otherData = property.otherData || {};
      const location = (otherData.location as Record<string, unknown>) || {};
      const price = (otherData.price as Record<string, unknown>) || {};
      const flatfoxData = (otherData.flatfoxData as Record<string, unknown>) || {};
      const images = (otherData.images as Array<{ url: string; alt?: string; caption?: string }>) || [];

      // Extract address components - check both location and flatfoxData for state
      const addressStr = (location.address as string) || '';
      const city = (location.city as string) || '';
      const zipCode = (location.zipCode as string) || '';
      // State can be in location.state or flatfoxData.state
      const state = (location.state as string) || (flatfoxData.state as string) || '';
      
      // Parse street from address if it contains comma
      let street = addressStr;
      if (addressStr.includes(',')) {
        street = addressStr.split(',')[0].trim();
      }

      // Extract coordinates
      const coordinates = location.coordinates as { lat?: number; lng?: number } | undefined;
      const lat = coordinates?.lat;
      const lng = coordinates?.lng;

      // Build location coordinates (must have both lat and lng)
      let locationCoords: [number, number] | null = null;
      if (lat !== undefined && lng !== undefined && !isNaN(lat) && !isNaN(lng)) {
        locationCoords = [lng, lat]; // GeoJSON format: [longitude, latitude]
      }

      // If no coordinates, we can't create a valid apartment
      if (!locationCoords) {
        this.logger?.warn(
          { propertyId: property.id },
          'Property missing coordinates, cannot create apartment'
        );
        return null;
      }

      // Extract pricing (use null for missing values)
      const rent = (price.amount as number) || 
                   (price.rentGross as number) || 
                   (price.rentNet as number) || 
                   property.price || 
                   null;
      const deposit = (price.deposit as number) || null;

      // Extract property details
      // For bedrooms: use rooms, numberOfRooms, or livingspace as fallback
      let bedrooms: number | null = null;
      if ((otherData.rooms as number) !== undefined) {
        bedrooms = Math.round(otherData.rooms as number);
      } else if ((otherData.numberOfRooms as number) !== undefined) {
        bedrooms = Math.round(otherData.numberOfRooms as number);
      } else if ((flatfoxData.numberOfRooms as number) !== undefined) {
        bedrooms = Math.round(flatfoxData.numberOfRooms as number);
      }

      // For bathrooms: use baths, or default to 1 if bedrooms exist, otherwise 0
      let bathrooms: number | null = null;
      if ((otherData.baths as number) !== undefined) {
        bathrooms = Math.round(otherData.baths as number);
      } else if (bedrooms !== null && bedrooms > 0) {
        // Default to 1 bathroom if we have bedrooms but no bathroom count
        bathrooms = 1;
      } else {
        // Default to 0 if no data available
        bathrooms = 0;
      }

      // Source website to determine which scraper was used
      const sourceWebsite = (otherData.sourceWebsite as string) || 'unknown';
      const isFlatfox = sourceWebsite.includes('flatfox');
      const isAlloggiticino = sourceWebsite.includes('alloggiticino');
      
      // Extract important data from scrapers based on source
      // Property ID from Flatfox (pk) or Alloggiticino (propertyId)
      const sourcePropertyId = isFlatfox 
        ? (flatfoxData.pk as number | undefined) 
        : (otherData.propertyId as string | number | undefined) || null;
      
      // Floor information
      const floor = isFlatfox 
        ? (flatfoxData.floor as number) 
        : (otherData.floor as number) || null;
      
      // Year information (mainly from Flatfox)
      const yearBuilt = isFlatfox 
        ? (flatfoxData.yearBuilt as number) 
        : null;
      const yearRenovated = isFlatfox 
        ? (flatfoxData.yearRenovated as number) 
        : null;
      
      // Square footage / Surface area
      const squareFootage = isFlatfox
        ? ((flatfoxData.surfaceLiving as number) || 
           (flatfoxData.surfaceUsable as number) || 
           (flatfoxData.livingspace as number) || 
           null)
        : ((otherData.size as number) || null);
      
      // Reference number (Flatfox)
      const reference = isFlatfox 
        ? (flatfoxData.reference as string) 
        : null;
      
      // Features (Alloggiticino)
      const features = isAlloggiticino 
        ? (otherData.features as string[]) 
        : null;
      
      // Offer type (Flatfox)
      const offerType = isFlatfox 
        ? (flatfoxData.offerType as string) 
        : null;
      
      // Original property type
      const originalPropertyType = (otherData.originalPropertyType as string) || null;

      // Transform images - always include url, caption, and isPrimary
      const transformedImages = images.length > 0
        ? images.map((img, index) => ({
            url: img.url || '',
            caption: img.alt || img.caption || '',
            isPrimary: index === 0, // First image is primary
          }))
        : []; // Empty array if no images

      // Always include all keys with empty strings or null for missing values
      // Note: For required fields in backend validation, we provide defaults:
      // - propertyType: default to "apartment" if empty
      // - bathrooms: default to 0 if null
      // - state: use empty string (backend should handle this, but we'll try to provide a value)
      return {
        title: property.title || '',
        description: property.description || '',
        address: {
          street: street || '',
          city: city || '',
          state: state || 'CH', // Default to 'CH' if state is missing (Switzerland country code)
          zipCode: zipCode || '',
        },
        location: {
          type: 'Point' as const,
          coordinates: locationCoords,
        },
        pricing: {
          rent: rent !== null ? Math.round(rent) : null,
          deposit: deposit !== null ? Math.round(deposit) : null,
        },
        propertyDetails: {
          bedrooms: bedrooms !== null ? bedrooms : null,
          bathrooms: bathrooms !== null ? bathrooms : 0, // Default to 0 if null (required field)
          propertyType: normalizePropertyType(
            (otherData.propertyType as string) || 
            (flatfoxData.propertyType as string)
          ), // Normalized to ensure it's one of the allowed API types
          // Additional important fields from scrapers
          propertyId: sourcePropertyId !== null ? String(sourcePropertyId) : undefined,
          floor: floor !== null ? floor : undefined,
          yearBuilt: yearBuilt !== null ? yearBuilt : undefined,
          yearRenovated: yearRenovated !== null ? yearRenovated : undefined,
          squareFootage: squareFootage !== null ? Math.round(squareFootage) : undefined,
          reference: reference || undefined,
        },
        // Metadata with additional scraper information (dynamic based on source)
        ...(sourcePropertyId !== null || reference || floor !== null || yearBuilt !== null || 
            yearRenovated !== null || (flatfoxData.surfaceLiving as number) || 
            (flatfoxData.surfaceUsable as number) || (flatfoxData.livingspace as number) || 
            (features && features.length > 0) || offerType || 
            (flatfoxData.objectCategory as string) || originalPropertyType
          ? {
              metadata: (() => {
                const meta: Record<string, unknown> = { sourceWebsite };
                
                // Common fields
                if (sourcePropertyId !== null) meta.sourcePropertyId = sourcePropertyId;
                if (floor !== null) meta.floor = floor;
                if (originalPropertyType) meta.originalPropertyType = originalPropertyType;
                
                // Flatfox-specific metadata
                if (isFlatfox) {
                  if (reference) meta.reference = reference;
                  if (yearBuilt !== null) meta.yearBuilt = yearBuilt;
                  if (yearRenovated !== null) meta.yearRenovated = yearRenovated;
                  const sl = (flatfoxData.surfaceLiving as number);
                  if (sl !== undefined && sl !== null) meta.surfaceLiving = sl;
                  const su = (flatfoxData.surfaceUsable as number);
                  if (su !== undefined && su !== null) meta.surfaceUsable = su;
                  const ls = (flatfoxData.livingspace as number);
                  if (ls !== undefined && ls !== null) meta.livingspace = ls;
                  if (offerType) meta.offerType = offerType;
                  const oc = (flatfoxData.objectCategory as string);
                  if (oc) meta.objectCategory = oc;
                  const ot = (flatfoxData.objectType as string);
                  if (ot) meta.objectType = ot;
                  const pk = (flatfoxData.pk as number);
                  if (pk) meta.pk = pk;
                  const slug = (flatfoxData.slug as string);
                  if (slug) meta.slug = slug;
                  const status = (flatfoxData.status as string);
                  if (status) meta.status = status;
                  const smgId = (flatfoxData.smgId as string);
                  if (smgId) meta.smgId = smgId;
                  const agency = (flatfoxData.agency as Record<string, unknown>);
                  if (agency) meta.agency = agency;
                }
                
                // Alloggiticino-specific metadata
                if (isAlloggiticino) {
                  if (features && features.length > 0) meta.features = features;
                  const propertyId = (otherData.propertyId as string | number);
                  if (propertyId) meta.propertyId = propertyId;
                  const scrapedAt = (otherData.scrapedAt as string);
                  if (scrapedAt) meta.scrapedAt = scrapedAt;
                  const propertyDetails = (otherData.propertyDetails as Record<string, unknown>);
                  if (propertyDetails) meta.propertyDetails = propertyDetails;
                  const amenities = (otherData.amenities as Record<string, unknown>);
                  if (amenities) meta.amenities = amenities;
                }
                
                return meta;
              })(),
            }
          : {}),
        images: transformedImages,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger?.error(
        { propertyId: property.id, error: errorMessage },
        'Failed to transform property to apartment format'
      );
      return null;
    }
  }

  private async sendBulkImportToExternalAPI(payload: BulkImportPayload): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.externalApiKey) {
      headers['Authorization'] = `Bearer ${this.externalApiKey}`;
    }

    try {
      const response = await axios.post(this.externalApiUrl, payload, {
        headers,
        timeout: 60000, // Increased timeout for bulk operations
      });

      if (response.status < 200 || response.status >= 300) {
        throw new Error(
          `External API returned status ${response.status}: ${JSON.stringify(response.data)}`
        );
      }

      // Log success response
      this.logger?.info(
        {
          status: response.status,
          responseData: response.data,
          apartmentCount: payload.apartments.length,
        },
        'Bulk import successful'
      );
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const errorMessage = error.response
          ? `Status ${error.response.status}: ${JSON.stringify(error.response.data)}`
          : error.message;
        throw new Error(`Failed to send bulk import to external API: ${errorMessage}`);
      }
      throw error;
    }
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

