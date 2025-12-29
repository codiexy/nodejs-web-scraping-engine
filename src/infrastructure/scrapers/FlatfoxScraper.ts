import { BaseScraper } from './BaseScraper.js';
import type { Property, Media } from '../../domain/entities/Property.js';
import { OptionsService } from '../../application/services/OptionsService.js';
import type { Logger } from 'pino';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { isWithinLastMonths } from '../../utils/dateFilter.js';
import type { IInitialScrapingRepository } from '../../domain/interfaces/IInitialScrapingRepository.js';
import {
  mapFlatfoxCategoryToPropertyType,
  normalizePropertyType,
} from '../../utils/propertyTypeMapper.js';

interface FlatfoxListing {
  pk: number;
  slug?: string;
  url?: string;
  short_url?: string;
  status?: string;
  offer_type?: string;
  object_category?: string;
  object_type?: string;
  reference?: string;
  price_display?: number;
  price_display_type?: string;
  price_unit?: string;
  rent_net?: number | null;
  rent_charges?: number | null;
  rent_gross?: number | null;
  short_title?: string;
  public_title?: string;
  description_title?: string;
  description?: string;
  surface_living?: number | null;
  surface_property?: number | null;
  surface_usable?: number | null;
  space_display?: number | null;
  number_of_rooms?: string | number | null;
  floor?: number | null;
  street?: string | null;
  zipcode?: number | null;
  city?: string | null;
  public_address?: string;
  latitude?: number;
  longitude?: number;
  year_built?: number | null;
  year_renovated?: number | null;
  cover_image?: {
    pk?: number;
    url?: string;
    url_thumb_m?: string;
    url_listing_search?: string;
  } | null;
  images?: number[];
  agency?: {
    name?: string | null;
  };
  country?: string;
  state?: string | null;
  smg_id?: string;
  livingspace?: number | null;
  created_at?: string; // ISO date string from API
  updated_at?: string; // ISO date string from API
  date_created?: string; // Alternative date field
  date_published?: string; // Alternative date field
}

interface FlatfoxPaginatedResponse {
  count: number;
  next: string | null;
  previous: string | null;
  results: FlatfoxListing[];
}

interface FlatfoxPinResponse {
  pk: number;
  smg_id?: string;
  latitude?: number;
  longitude?: number;
  price_display?: number;
  price_display_type?: string;
  price_unit?: string;
  selling_price?: number | null;
  is_in_region?: boolean;
  [key: string]: unknown; // For other fields
}

/**
 * Allowed Flatfox property categories that can be mapped to API types
 */
const ALLOWED_PROPERTY_CATEGORIES = [
  'APARTMENT',      // Maps to 'apartment'
  'HOUSE',          // Maps to 'house'
  'SHARED',         // Maps to 'studio' (room in shared flat)
] as const;

/**
 * Check if a Flatfox listing is allowed based on property type
 */
function isAllowedPropertyType(listing: FlatfoxListing): boolean {
  const propertyType = mapFlatfoxCategoryToPropertyType(listing.object_category);
  return propertyType !== null;
}

export class FlatfoxScraper extends BaseScraper {
  private readonly apiBaseUrl: string;
  private readonly pinApiUrl = 'https://flatfox.ch/api/v1/pin/';
  private readonly baseUrl = 'https://flatfox.ch';
  private readonly defaultLimit = 25;
  private readonly optionsService?: OptionsService;
  private initialScrapingRepository?: IInitialScrapingRepository;

  constructor(
    logger: Logger, 
    optionsService?: OptionsService,
    initialScrapingRepository?: IInitialScrapingRepository
  ) {
    super(logger);
    this.optionsService = optionsService;
    this.initialScrapingRepository = initialScrapingRepository;
    // Get base API URL from environment variable
    // Extract base URL from LISTING_API_URL or use default
    const listingApiUrl = process.env.LISTING_API_URL || '';
    if (listingApiUrl) {
      try {
        const urlObj = new URL(listingApiUrl);
        // Extract base URL without query parameters
        this.apiBaseUrl = `${urlObj.protocol}//${urlObj.host}${urlObj.pathname}`;
      } catch {
        // If parsing fails, use default
        this.apiBaseUrl = 'https://flatfox.ch/api/v1/public-listing/';
      }
    } else {
      this.apiBaseUrl = 'https://flatfox.ch/api/v1/public-listing/';
    }
  }

  /**
   * Check if pre-scraping mode is enabled
   * When Flatfox is enabled, all functionalities including pre-scraping are available
   */
  private isPreScrapingEnabled(): boolean {
    return process.env.ENABLE_FLATFOX === 'true' && !!this.initialScrapingRepository;
  }

  supports(url: string): boolean {
    return url.includes('flatfox.ch');
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * Get default headers for Flatfox API requests
   */
  private getDefaultHeaders(): Record<string, string> {
    return {
      'accept': 'application/json',
      'accept-encoding': 'gzip, deflate, br, zstd',
      'accept-language': 'en',
      'content-type': 'application/json',
      'referer': 'https://flatfox.ch/en/search/',
      'sec-ch-ua': '"Google Chrome";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-origin',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'x-csrftoken': '',
      'x-datasource': 'web',
    };
  }


  /**
   * Convert Flatfox listing to Property entity with otherData JSON
   */
  private convertFlatfoxListing(listing: FlatfoxListing): Property {
    const images: Media[] = [];

    // Add cover image
    if (listing.cover_image?.url) {
      const imageUrl = listing.cover_image.url.startsWith('http')
        ? listing.cover_image.url
        : `${this.baseUrl}${listing.cover_image.url}`;
      images.push({
        url: imageUrl,
        type: 'image',
      });
    }

    // Build property details URL
    let propertyDetailsUrl: string;
    if (listing.url) {
      propertyDetailsUrl = listing.url.startsWith('http')
        ? listing.url
        : `${this.baseUrl}${listing.url}`;
    } else if (listing.short_url) {
      propertyDetailsUrl = listing.short_url.startsWith('http')
        ? listing.short_url
        : `${this.baseUrl}${listing.short_url}`;
    } else if (listing.slug && listing.pk) {
      propertyDetailsUrl = `${this.baseUrl}/en/flat/${listing.slug}/${listing.pk}/`;
    } else {
      propertyDetailsUrl = `${this.baseUrl}/en/flat/${listing.pk}/`;
    }

    // Extract rooms from number_of_rooms string or number (e.g., "3.5", "4.0", or 3.5)
    let rooms: number | undefined;
    if (listing.number_of_rooms) {
      const roomsStr = typeof listing.number_of_rooms === 'string' 
        ? listing.number_of_rooms 
        : String(listing.number_of_rooms);
      const roomsMatch = roomsStr.match(/(\d+[.,]?\d*)/);
      if (roomsMatch) {
        rooms = Math.floor(parseFloat(roomsMatch[1].replace(',', '.')));
      } else if (typeof listing.number_of_rooms === 'number') {
        rooms = Math.floor(listing.number_of_rooms);
      }
    }

    // Determine size (prefer surface_living, fallback to space_display)
    const size = listing.surface_living ?? listing.space_display ?? undefined;

    // Determine price (prefer rent_gross, fallback to price_display)
    const priceAmount = listing.rent_gross ?? listing.price_display ?? 0;

    // Build address
    let address: string | undefined;
    if (listing.street) {
      address = listing.street;
      if (listing.zipcode && listing.city) {
        address = `${listing.street}, ${listing.zipcode} ${listing.city}`;
      }
    } else if (listing.public_address) {
      address = listing.public_address;
    }

    // Build otherData JSON with all extracted data
    const otherData: Record<string, unknown> = {
      price: {
        amount: priceAmount,
        currency: 'CHF',
        rentNet: listing.rent_net,
        rentCharges: listing.rent_charges,
        rentGross: listing.rent_gross,
        priceDisplay: listing.price_display,
        priceDisplayType: listing.price_display_type,
        priceUnit: listing.price_unit,
      },
      location: {
        address: address || undefined,
        city: listing.city || undefined,
        zipCode: listing.zipcode?.toString() || undefined,
        state: listing.state || undefined,
        country: listing.country || 'CH',
        coordinates:
          listing.latitude && listing.longitude
            ? {
                lat: listing.latitude,
                lng: listing.longitude,
              }
            : undefined,
      },
      rooms,
      size,
      images: images.length > 0 ? images : [],
      sourceWebsite: 'flatfox.ch',
      propertyDetailsUrl, // Store the property details URL for Step 2
      // Store additional Flatfox-specific data
      flatfoxData: {
        pk: listing.pk,
        slug: listing.slug,
        status: listing.status,
        offerType: listing.offer_type,
        objectCategory: listing.object_category,
        objectType: listing.object_type,
        reference: listing.reference,
        floor: listing.floor,
        yearBuilt: listing.year_built,
        yearRenovated: listing.year_renovated,
        agency: listing.agency,
        smgId: listing.smg_id,
        state: listing.state,
        surfaceLiving: listing.surface_living,
        surfaceProperty: listing.surface_property,
        surfaceUsable: listing.surface_usable,
        numberOfRooms: listing.number_of_rooms,
        livingspace: listing.livingspace,
      },
      // Map to API property type for easy access (normalized to ensure it's valid)
      propertyType: normalizePropertyType(
        mapFlatfoxCategoryToPropertyType(listing.object_category)
      ),
    };

    return {
      title: listing.public_title || listing.short_title || `Property ${listing.pk}`,
      description: listing.description || listing.description_title || undefined,
      price: priceAmount > 0 ? priceAmount : undefined,
      otherData,
    };
  }

  /**
   * Get limit from options service or use default
   */
  private async getLimit(): Promise<number> {
    if (!this.optionsService) {
      return this.defaultLimit;
    }

    return await this.optionsService.getNumber('flat_fox_limit', this.defaultLimit);
  }

  /**
   * Get offset from options service or use 0
   */
  private async getOffset(): Promise<number> {
    if (!this.optionsService) {
      return 0;
    }

    return await this.optionsService.getNumber('flat_fox_offset', 0);
  }

  /**
   * Save limit to options service
   */
  private async saveLimit(limit: number): Promise<void> {
    if (!this.optionsService) {
      return;
    }

    await this.optionsService.setNumber('flat_fox_limit', limit);
  }

  /**
   * Save offset to options service
   */
  private async saveOffset(offset: number): Promise<void> {
    if (!this.optionsService) {
      return;
    }

    await this.optionsService.setNumber('flat_fox_offset', offset);
  }

  /**
   * Fetch all properties from Flatfox API with pagination
   * Uses limit and offset from options table, saves updated values after each page
   */
  private async fetchAllPropertiesWithPagination(): Promise<FlatfoxListing[]> {
    const allListings: FlatfoxListing[] = [];
    
    // Get initial limit and offset from options table
    let limit = await this.getLimit();
    let offset = await this.getOffset();

    this.logger.info(
      { initialOffset: offset, initialLimit: limit },
      'Starting paginated fetch of all Flatfox properties'
    );

    // Save initial limit if not already saved
    await this.saveLimit(limit);

    await this.sleep();

    try {
      // Build URL with pagination parameters
      const params = new URLSearchParams();
      params.append('limit', limit.toString());
      params.append('offset', offset.toString());

      const apiUrl = `${this.apiBaseUrl}?${params.toString()}`;

      this.logger.debug(
        { offset, limit, apiUrl },
        'Fetching properties page'
      );

      const response = await axios.get<FlatfoxPaginatedResponse>(apiUrl, {
        headers: this.getDefaultHeaders(),
        timeout: 30000,
      });

      const { results, next, count } = response.data;

      this.logger.debug(
        {
          offset,
          limit,
          resultsCount: results.length,
          totalCount: count,
          hasNext: !!next,
        },
        'Fetched properties page'
      );

      // Add results to the collection
      allListings.push(...results);

      // Check if there's more data
      if (!next || results.length === 0) {
        this.logger.info(
          {
            totalFetched: allListings.length,
            totalAvailable: count,
            finalOffset: offset,
          },
          'Completed paginated fetch - no more pages available'
        );
        // Reset offset to 0 when done (for next full run)
        await this.saveOffset(0);
      } else {
        // Increment offset for next page and save it
        offset += limit;
        await this.saveOffset(offset);
        this.logger.debug(
          { newOffset: offset },
          'Updated offset for next page'
        );
      }
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
          offset,
          limit,
        },
        'Failed to fetch properties page'
      );
      // Save current offset even on error so we can resume
      await this.saveOffset(offset);
      throw error;
    }

    return allListings;
  }

  /**
   * Check if a listing is from the last 3 months based on available date fields
   */
  private isListingRecent(listing: FlatfoxListing): boolean {
    // Try different date fields that might be available in the API
    const dateFields = [
      listing.created_at,
      listing.updated_at,
      listing.date_created,
      listing.date_published,
    ];

    for (const dateField of dateFields) {
      if (dateField && isWithinLastMonths(dateField, 3)) {
        return true;
      }
    }

    // If no date field is available, we'll assume it's recent
    // The FetchListingAPI will check the database to see if it already exists
    return true;
  }

  /**
   * Phase 1: Pre-Scraping - Fetch from Pin API and store in initial_scraping table
   * This method fetches minimal data from the Pin API and stores it for Phase 2 processing
   */
  async preScraping(): Promise<{ created: number; skipped: number }> {
    if (!this.initialScrapingRepository) {
      throw new Error('InitialScrapingRepository is required for pre-scraping');
    }

    this.logger.info('Starting Flatfox pre-scraping (Phase 1)');

    try {
      // Build Pin API URL with filters - only allowed property types
      const params = new URLSearchParams();
      params.append('max_count', '1000');
      // Only fetch allowed property categories
      for (const category of ALLOWED_PROPERTY_CATEGORIES) {
        params.append('object_category', category);
      }
      params.append('offer_type', 'RENT');
      params.append('offer_type', 'SALE');
      params.append('ordering', '-insertion');

      const pinApiUrl = `${this.pinApiUrl}?${params.toString()}`;

      this.logger.debug({ pinApiUrl }, 'Fetching from Pin API');

      await this.sleep();

      const response = await axios.get<FlatfoxPinResponse[]>(pinApiUrl, {
        headers: this.getDefaultHeaders(),
        timeout: 30000,
      });

      const pinData = response.data;
      this.logger.info(
        { count: pinData.length },
        'Fetched data from Pin API'
      );

      let created = 0;
      let skipped = 0;

      // Process each pin entry
      for (const pin of pinData) {
        try {
          // Generate unique key and value for duplicate prevention
          // Using pk as unique identifier
          const uniqueKey = 'flatfox_pk';
          const uniqueValue = pin.pk.toString();

          // Check if already exists
          const existing = await this.initialScrapingRepository.findByUniqueKey(
            uniqueKey,
            uniqueValue
          );

          if (existing) {
            skipped++;
            this.logger.debug({ pk: pin.pk }, 'Skipping duplicate entry');
            continue;
          }

          // Normalize price to monthly
          let normalizedPrice = pin.price_display;
          if (normalizedPrice && pin.price_unit) {
            const priceUnit = pin.price_unit.toLowerCase();
            if (priceUnit.includes('year') || priceUnit.includes('annual')) {
              normalizedPrice = Math.round(normalizedPrice / 12);
            } else if (priceUnit.includes('week')) {
              normalizedPrice = Math.round(normalizedPrice * 4.33); // Approximate monthly
            } else if (priceUnit.includes('day')) {
              normalizedPrice = Math.round(normalizedPrice * 30); // Approximate monthly
            }
          }

          // Build other_data with all pin data
          const otherData: Record<string, unknown> = {
            ...pin,
            normalizedPrice,
            priceDisplay: pin.price_display,
            priceDisplayType: pin.price_display_type,
            priceUnit: pin.price_unit,
            location: pin.latitude && pin.longitude
              ? {
                  latitude: pin.latitude,
                  longitude: pin.longitude,
                }
              : undefined,
          };

          // Create initial scraping entry
          await this.initialScrapingRepository.create({
            fk: pin.pk,
            otherData,
            status: 0, // Pending
            uniqueKey,
            uniqueValue,
          });

          created++;
        } catch (error) {
          this.logger.error(
            {
              pk: pin.pk,
              error: error instanceof Error ? error.message : String(error),
            },
            'Failed to create initial scraping entry'
          );
          // Continue with next entry
        }
      }

      this.logger.info(
        { created, skipped, total: pinData.length },
        'Pre-scraping completed'
      );

      return { created, skipped };
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
        },
        'Pre-scraping failed'
      );
      throw error;
    }
  }

  /**
   * Phase 2: Main Scraping - Fetch detailed data from initial_scraping pending entries
   * This method processes only pending entries from initial_scraping table
   */
  private async scrapeFromInitialScraping(limit: number = 25): Promise<Property[]> {
    if (!this.initialScrapingRepository) {
      throw new Error('InitialScrapingRepository is required for Phase 2 scraping');
    }

    this.logger.info({ limit }, 'Starting Phase 2 scraping from initial_scraping');

    // Fetch pending entries (status = 0)
    const pendingEntries = await this.initialScrapingRepository.findByStatus(0, limit, 0);

    if (pendingEntries.length === 0) {
      this.logger.info('No pending entries in initial_scraping');
      return [];
    }

    this.logger.info(
      { count: pendingEntries.length },
      'Found pending entries in initial_scraping'
    );

    const properties: Property[] = [];

    // Process each pending entry
    for (const entry of pendingEntries) {
      try {
        if (!entry.fk) {
          this.logger.warn(
            { id: entry.id },
            'Entry has no FK, skipping'
          );
          await this.initialScrapingRepository.updateStatus(entry.id, 2); // Error
          continue;
        }

        // Fetch full listing details using FK
        const listing = await this.fetchListingByPk(entry.fk);

        if (!listing) {
          this.logger.warn(
            { id: entry.id, fk: entry.fk },
            'Failed to fetch listing by PK'
          );
          await this.initialScrapingRepository.updateStatus(entry.id, 2); // Error
          continue;
        }

        // Convert to Property entity
        const property = this.convertFlatfoxListing(listing);
        properties.push(property);

        // Update status to Done (1)
        await this.initialScrapingRepository.updateStatus(entry.id, 1);

        // Small delay between requests
        await this.sleep();
      } catch (error) {
        this.logger.error(
          {
            id: entry.id,
            fk: entry.fk,
            error: error instanceof Error ? error.message : String(error),
          },
          'Failed to process initial scraping entry'
        );
        // Mark as error
        try {
          await this.initialScrapingRepository.updateStatus(entry.id, 2);
        } catch (updateError) {
          this.logger.error(
            { id: entry.id, error: updateError },
            'Failed to update entry status to error'
          );
        }
      }
    }

    this.logger.info(
      { propertiesFound: properties.length },
      'Phase 2 scraping completed'
    );

    return properties;
  }

  /**
   * Fetch a single listing by PK from Flatfox API
   */
  private async fetchListingByPk(pk: number): Promise<FlatfoxListing | null> {
    try {
      const params = new URLSearchParams();
      params.append('pk', pk.toString());
      params.append('expand', 'cover_image');

      const apiUrl = `${this.apiBaseUrl}?${params.toString()}`;

      const response = await axios.get<FlatfoxPaginatedResponse>(apiUrl, {
        headers: this.getDefaultHeaders(),
        timeout: 30000,
      });

      if (response.data.results && response.data.results.length > 0) {
        return response.data.results[0];
      }

      return null;
    } catch (error) {
      this.logger.error(
        { pk, error: error instanceof Error ? error.message : String(error) },
        'Failed to fetch listing by PK'
      );
      return null;
    }
  }

  async scrapeListingsPage(): Promise<Property[]> {
    // Check if pre-scraping mode is enabled
    if (this.isPreScrapingEnabled() && this.initialScrapingRepository) {
      // Phase 2: Scrape from initial_scraping table
      return await this.scrapeFromInitialScraping();
    }

    // Original behavior: Direct scraping from API
    try {
      // Always use pagination with limit and offset from options table
      // URL format: https://flatfox.ch/api/v1/public-listing/?expand=cover_image&include=is_liked&include=is_disliked&include=is_subscribed&limit=1
      const flatfoxListings = await this.fetchAllPropertiesWithPagination();

      // Filter to only include allowed property types
      const allowedListings = flatfoxListings.filter((listing) => {
        const isAllowed = isAllowedPropertyType(listing);
        if (!isAllowed) {
          this.logger.debug(
            { 
              pk: listing.pk, 
              category: listing.object_category,
              type: listing.object_type,
              title: listing.public_title || listing.short_title 
            },
            'Skipping listing - property type not allowed'
          );
        }
        return isAllowed;
      });

      // Filter to only include listings from the last 3 months
      const recentListings = allowedListings.filter((listing) => {
        const isRecent = this.isListingRecent(listing);
        if (!isRecent) {
          this.logger.debug(
            { pk: listing.pk, title: listing.public_title || listing.short_title },
            'Skipping listing older than 3 months'
          );
        }
        return isRecent;
      });

      this.logger.info(
        { 
          totalListings: flatfoxListings.length,
          allowedListings: allowedListings.length,
          recentListings: recentListings.length,
          filteredByType: flatfoxListings.length - allowedListings.length,
          filteredByDate: allowedListings.length - recentListings.length
        },
        'Filtered listings by property type and date'
      );

      // Convert to Property entities
      const properties = recentListings.map((listing) =>
        this.convertFlatfoxListing(listing)
      );

      this.logger.info(
        { propertiesFound: properties.length },
        'Flatfox listings page scraped'
      );

      return properties;
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
        },
          'Failed to scrape Flatfox listings page'
        );
        return [];
      }
    }

  /**
   * Scrape property details from HTML page - Step 2
   * Parses HTML and extracts full property data
   */
  async scrapePropertyDetailsFromHtml(html: string, propertyDetailsUrl: string): Promise<Property> {
    this.logger.info({ propertyDetailsUrl }, 'Scraping property details from HTML');

    try {
      const $ = cheerio.load(html);

      // Extract title from widget-listing-title
      const titleElement = $('.widget-listing-title h1');
      const title = titleElement.text().trim() || $('h1').first().text().trim() || '';

      // Extract subtitle/address from h2
      const subtitle = $('.widget-listing-title h2').text().trim() || '';

      // Extract full description from markdown div
      let description = '';
      const markdownDiv = $('.markdown');
      if (markdownDiv.length > 0) {
        // Get text content, preserving line breaks
        description = markdownDiv.text().trim();
      }
      
      // Also check for user-generated-content strong tag
      const userContent = $('.user-generated-content').text().trim();
      if (userContent && !description.includes(userContent)) {
        description = userContent + (description ? '\n\n' + description : '');
      }

      // Fallback to meta description if nothing found
      if (!description) {
        description = $('meta[name="description"]').attr('content') || '';
      }

      // Extract images from flat-detail-gallery
      const images: Media[] = [];
      $('.flat-detail-gallery figure').each((_, elem) => {
        // Try to get the full image URL from the anchor href
        const anchor = $(elem).find('a[itemprop="contentUrl"]');
        const fullImageUrl = anchor.attr('href');
        
        // Fallback to img src
        const img = $(elem).find('img');
        const imgSrc = img.attr('src') || img.attr('data-src');
        
        // Get alt text
        const alt = img.attr('alt') || '';
        
        // Get caption if available
        const caption = $(elem).find('[itemprop="caption"]').text().trim();

        if (fullImageUrl) {
          const imageUrl = fullImageUrl.startsWith('http') 
            ? fullImageUrl 
            : `${this.baseUrl}${fullImageUrl}`;
          images.push({
            url: imageUrl,
            type: 'image',
            alt: alt || caption || undefined,
          });
        } else if (imgSrc) {
          const imageUrl = imgSrc.startsWith('http') 
            ? imgSrc 
            : `${this.baseUrl}${imgSrc}`;
          images.push({
            url: imageUrl,
            type: 'image',
            alt: alt || caption || undefined,
          });
        }
      });

      // Extract property details from tables
      const propertyDetails: Record<string, unknown> = {};

      // Extract rent information
      const rentTable = $('h2:contains("Rent")').next('table');
      if (rentTable.length > 0) {
        rentTable.find('tbody tr').each((_, row) => {
          const label = $(row).find('td').first().text().trim();
          const value = $(row).find('td').last().text().trim();
          if (label && value) {
            propertyDetails[label.toLowerCase().replace(/\s+/g, '_')] = value;
          }
        });
      }

      // Extract details information
      const detailsTable = $('h2:contains("Details")').next('table');
      if (detailsTable.length > 0) {
        detailsTable.find('tbody tr').each((_, row) => {
          const label = $(row).find('td').first().text().trim();
          const value = $(row).find('td').last().text().trim();
          if (label && value) {
            const key = label.toLowerCase().replace(/\s+/g, '_');
            propertyDetails[key] = value;
            
            // Parse specific fields
            if (key === 'usable_space' || key === 'space') {
              const spaceMatch = value.match(/(\d+(?:[.,]\d+)?)\s*m²/i);
              if (spaceMatch) {
                propertyDetails.usableSpace = parseFloat(spaceMatch[1].replace(',', '.'));
              }
            } else if (key === 'floor') {
              // Extract floor number if possible
              const floorMatch = value.match(/(\d+)/);
              if (floorMatch) {
                propertyDetails.floorNumber = parseInt(floorMatch[1], 10);
              }
            } else if (key === 'facilities') {
              // Split facilities into array
              const facilities = value.split(',').map(f => f.trim()).filter(f => f);
              propertyDetails.facilities = facilities;
            } else if (key === 'available') {
              propertyDetails.availableDate = value;
            } else if (key === 'reference') {
              propertyDetails.reference = value;
            }
          }
        });
      }

      // Extract documents
      const documents: Array<{ url: string; name?: string }> = [];
      $('table tbody tr').each((_, row) => {
        const label = $(row).find('td').first().text().trim();
        if (label === 'Documents:') {
          $(row).find('td a').each((_, link) => {
            const docUrl = $(link).attr('href');
            const docName = $(link).text().trim();
            if (docUrl) {
              const fullDocUrl = docUrl.startsWith('http') 
                ? docUrl 
                : `${this.baseUrl}${docUrl}`;
              documents.push({
                url: fullDocUrl,
                name: docName || undefined,
              });
            }
          });
        }
      });
      if (documents.length > 0) {
        propertyDetails.documents = documents;
      }

      // Extract advertiser information
      const advertiserSection = $('h3:contains("Advertiser")').parent();
      const advertiserInfo: Record<string, unknown> = {};
      
      if (advertiserSection.length > 0) {
        const advertiserName = advertiserSection.find('div').first().text().trim();
        if (advertiserName) {
          advertiserInfo.name = advertiserName;
        }
        
        // Extract address lines
        const addressLines: string[] = [];
        advertiserSection.find('div').each((_, div) => {
          const text = $(div).text().trim();
          if (text && text !== advertiserName && !text.includes('Show all listings')) {
            addressLines.push(text);
          }
        });
        if (addressLines.length > 0) {
          advertiserInfo.address = addressLines.join(', ');
        }
        
        // Extract logo if available
        const logoImg = advertiserSection.find('.flat-details-logo img');
        if (logoImg.length > 0) {
          const logoUrl = logoImg.attr('src');
          if (logoUrl) {
            advertiserInfo.logo = logoUrl.startsWith('http') 
              ? logoUrl 
              : `${this.baseUrl}${logoUrl}`;
          }
        }
      }

      // Extract map/location iframe
      const mapIframe = $('.listing-iframe iframe');
      const mapUrl = mapIframe.attr('src') || '';
      if (mapUrl) {
        propertyDetails.mapUrl = mapUrl;
      }

      // Try to extract structured data from JSON-LD
      const structuredData: Record<string, unknown> = {};
      $('script[type="application/ld+json"]').each((_, elem) => {
        try {
          const jsonData = JSON.parse($(elem).html() || '{}');
          if (jsonData['@type'] === 'Product' || jsonData['@type'] === 'RealEstateListing') {
            Object.assign(structuredData, jsonData);
          }
        } catch (e) {
          // Ignore JSON parse errors
        }
      });

      // Build the updated otherData with full details
      const otherData: Record<string, unknown> = {
        subtitle,
        description,
        images: images.length > 0 ? images : undefined,
        propertyDetails,
        advertiser: Object.keys(advertiserInfo).length > 0 ? advertiserInfo : undefined,
        structuredData: Object.keys(structuredData).length > 0 ? structuredData : undefined,
        scrapedAt: new Date().toISOString(),
      };

      return {
        title,
        description,
        otherData,
      };
    } catch (error) {
      this.logger.error(
        {
          propertyDetailsUrl,
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to scrape property details from HTML'
      );
      throw error;
    }
  }
}

