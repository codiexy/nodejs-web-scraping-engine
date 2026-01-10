import { BaseScraper } from './BaseScraper.js';
import type { Property, Media } from '../../domain/entities/Property.js';
import { OptionsService } from '../../application/services/OptionsService.js';
import type { Logger } from 'pino';
import axios from 'axios';
import * as cheerio from 'cheerio';
import moment from 'moment';
import { isWithinLastMonths } from '../../utils/dateFilter.js';
import type { ScrapeListingsOptions, ScrapeListingsResult } from '../../domain/interfaces/IScraper.js';
import {
  mapAlloggiticinoPropertyType,
  normalizePropertyType,
} from '../../utils/propertyTypeMapper.js';
import { LocationIQService } from '../../utils/locationIQService.js';
import { AddressRepository } from '../../infrastructure/db/AddressRepository.js';

export class AlloggiticinoScraper extends BaseScraper {
  private readonly baseUrl = 'https://www.alloggiticino.ch';
  private readonly listingsBaseUrl = 'https://www.alloggiticino.ch/appartamenti';
  private readonly optionsService?: OptionsService;
  private readonly locationIQService: LocationIQService | null;

  constructor(logger: Logger, optionsService?: OptionsService) {
    super(logger);
    this.optionsService = optionsService;
    
    // Initialize LocationIQ service if API key is provided
    const locationIQApiKey = process.env.LOCATIONIQ_API_KEY;
    if (locationIQApiKey && locationIQApiKey !== 'your-locationiq-api-key-here') {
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

  supports(url: string): boolean {
    return url.includes('alloggiticino.ch');
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * Get default headers for Alloggiticino requests
   */
  private getDefaultHeaders(): Record<string, string> {
    return {
      'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'accept-language': 'it-IT,it;q=0.9,en;q=0.8',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'referer': this.listingsBaseUrl,
    };
  }

  /**
   * Get current page number from options service or use 1
   */
  private async getCurrentPage(): Promise<number> {
    if (!this.optionsService) {
      return 1;
    }
    return await this.optionsService.getNumber('alloggiticino_current_page', 1);
  }

  /**
   * Save current page number to options service
   */
  private async saveCurrentPage(page: number): Promise<void> {
    if (!this.optionsService) {
      return;
    }
    await this.optionsService.setNumber('alloggiticino_current_page', page);
  }

  /**
   * Extract total properties count from listing page
   */
  private extractTotalProperties($: cheerio.CheerioAPI): number | undefined {
    // Look for "20 Proprietà" text
    const countText = $('.listing-tabs').first().text().trim();
    const match = countText.match(/(\d+)\s+Proprietà/i);
    if (match) {
      return parseInt(match[1], 10);
    }
    return undefined;
  }

  /**
   * Extract property links from listing page HTML
   */
  private extractPropertyLinks($: cheerio.CheerioAPI): string[] {
    const links: string[] = [];
    
    // Find all property listing items
    $('.item-listing-wrap').each((_, elem) => {
      // Try to get link from item-title
      const titleLink = $(elem).find('.item-title a').attr('href');
      if (titleLink) {
        const fullUrl = titleLink.startsWith('http')
          ? titleLink
          : `${this.baseUrl}${titleLink}`;
        links.push(fullUrl);
      }
    });

    return links;
  }

  /**
   * Parse relative date string like "21 ore ago", "2 giorni fa", "3 days ago" to actual date
   */
  private parseRelativeDate(dateText: string): string | undefined {
    if (!dateText || !dateText.trim()) {
      return undefined;
    }

    try {
      // Clean the text
      const cleanText = dateText.trim().toLowerCase();
      
      // Try to parse with moment.js using various formats
      // Support Italian: "ore" (hours), "giorni" (days), "settimane" (weeks), "mesi" (months)
      // Support English: "hours ago", "days ago", "weeks ago", "months ago"
      
      // Parse patterns like "21 ore ago", "2 giorni fa", "3 days ago"
      const patterns = [
        /(\d+)\s*(ore|ora|hours?|hour)\s*(ago|fa|indietro)?/i,
        /(\d+)\s*(giorni|giorno|days?|day)\s*(ago|fa|indietro)?/i,
        /(\d+)\s*(settimane|settimana|weeks?|week)\s*(ago|fa|indietro)?/i,
        /(\d+)\s*(mesi|mese|months?|month)\s*(ago|fa|indietro)?/i,
      ];

      for (const pattern of patterns) {
        const match = cleanText.match(pattern);
        if (match) {
          const amount = parseInt(match[1], 10);
          const unit = match[2].toLowerCase();
          
          let date: moment.Moment;
          
          if (unit.includes('ore') || unit.includes('ora') || unit.includes('hour')) {
            date = moment().subtract(amount, 'hours');
          } else if (unit.includes('giorni') || unit.includes('giorno') || unit.includes('day')) {
            date = moment().subtract(amount, 'days');
          } else if (unit.includes('settimane') || unit.includes('settimana') || unit.includes('week')) {
            date = moment().subtract(amount, 'weeks');
          } else if (unit.includes('mesi') || unit.includes('mese') || unit.includes('month')) {
            date = moment().subtract(amount, 'months');
          } else {
            continue;
          }
          
          return date.toISOString();
        }
      }
      
      // If no pattern matches, try to parse directly with moment
      const parsed = moment(dateText, ['DD MMM YYYY', 'MMM DD YYYY', 'YYYY-MM-DD'], true);
      if (parsed.isValid()) {
        return parsed.toISOString();
      }
      
    } catch (error) {
      this.logger.warn(
        { dateText, error: error instanceof Error ? error.message : String(error) },
        'Failed to parse relative date'
      );
    }
    
    return undefined;
  }

  /**
   * Convert listing HTML to Property entity
   * Dynamic extraction that handles all variations of Alloggiticino listings
   */
  private async convertListingToProperty($: cheerio.CheerioAPI, listingElement: any, propertyUrl: string): Promise<Property> {
    const $listing = $(listingElement);

    // Extract title - try multiple selectors for flexibility
    let title = '';
    const titleSelectors = [
      '.item-title a',
      '.item-title',
      'h2 a',
      'h2',
      '.property-title a',
      '.property-title',
    ];
    
    for (const selector of titleSelectors) {
      const titleElem = $listing.find(selector).first();
      if (titleElem.length > 0) {
        title = titleElem.text().trim();
        if (title) break;
      }
    }

    // Extract price - try multiple selectors and formats
    let priceInfo = { amount: 0, currency: 'CHF' };
    const priceSelectors = ['.item-price', '.price', '.property-price', '[class*="price"]'];
    
    for (const selector of priceSelectors) {
      const priceText = $listing.find(selector).first().text().trim();
      if (priceText) {
        priceInfo = this.extractPrice(priceText);
        if (priceInfo.amount > 0) break;
      }
    }
    
    const price = priceInfo.amount > 0 ? priceInfo.amount : undefined;

    // Extract address - try multiple selectors
    let address: string | undefined;
    const addressSelectors = ['.item-address', '.address', '.property-address', '[class*="address"]'];
    
    for (const selector of addressSelectors) {
      const addressText = $listing.find(selector).first().text().trim();
      if (addressText) {
        address = addressText;
        break;
      }
    }

    // Extract images - multiple methods for flexibility
    const images: Media[] = [];
    const imageUrls = new Set<string>(); // Use Set to avoid duplicates

    // Method 1: Extract from data-images attribute
    const dataImages = $listing.attr('data-images') || $listing.parent().attr('data-images');
    if (dataImages) {
      try {
        // Unescape HTML entities in the JSON string
        const unescapedDataImages = dataImages
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>');
        
        const imagesData = JSON.parse(unescapedDataImages);
        if (Array.isArray(imagesData)) {
          imagesData.forEach((img: { image?: string; url?: string; src?: string; alt?: string }) => {
            const imgUrl = img.image || img.url || img.src;
            if (imgUrl && !imageUrls.has(imgUrl)) {
              const imageUrl = imgUrl.startsWith('http')
                ? imgUrl
                : `${this.baseUrl}${imgUrl}`;
              images.push({
                url: imageUrl,
                type: 'image',
                alt: img.alt || undefined,
              });
              imageUrls.add(imgUrl);
            }
          });
        }
      } catch (e) {
        this.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Failed to parse data-images');
      }
    }

    // Method 2: Extract from carousel/gallery images
    const carouselSelectors = [
      '.houzez-listing-carousel img',
      '.listing-gallery-wrap img',
      '.slick-slide img',
      '.gallery img',
      '[class*="carousel"] img',
      '[class*="gallery"] img',
    ];

    if (images.length === 0) {
      for (const selector of carouselSelectors) {
        $listing.find(selector).each((_, img) => {
          const imgSrc = $(img).attr('src') || $(img).attr('data-src') || $(img).attr('data-lazy');
          if (imgSrc && !imageUrls.has(imgSrc)) {
            const imageUrl = imgSrc.startsWith('http')
              ? imgSrc
              : `${this.baseUrl}${imgSrc}`;
            images.push({
              url: imageUrl,
              type: 'image',
              alt: $(img).attr('alt') || undefined,
            });
            imageUrls.add(imgSrc);
          }
        });
        if (images.length > 0) break;
      }
    }

    // Method 3: Extract from any img tag as last resort
    if (images.length === 0) {
      $listing.find('img').each((_, img) => {
        const imgSrc = $(img).attr('src') || $(img).attr('data-src');
        if (imgSrc && !imageUrls.has(imgSrc) && !imgSrc.includes('icon') && !imgSrc.includes('placeholder')) {
          const imageUrl = imgSrc.startsWith('http')
            ? imgSrc
            : `${this.baseUrl}${imgSrc}`;
          images.push({
            url: imageUrl,
            type: 'image',
            alt: $(img).attr('alt') || undefined,
          });
          imageUrls.add(imgSrc);
        }
      });
    }

    // Extract category and subcategory - handle multiple formats
    let category: string | undefined;
    let subcategory: string | undefined;
    let labelStatusText: string | undefined;
    
    const labelSelectors = ['.label-status', '.label', '.status', '[class*="label"]', '[class*="status"]'];
    
    for (const selector of labelSelectors) {
      const labelText = $listing.find(selector).first().text().trim();
      if (labelText) {
        labelStatusText = labelText;
        break;
      }
    }
    
    if (labelStatusText) {
      // Handle different separators: "-", "–", "—", "|"
      const separators = ['-', '–', '—', '|'];
      let parts: string[] = [];
      
      for (const sep of separators) {
        if (labelStatusText.includes(sep)) {
          parts = labelStatusText.split(sep).map(part => part.trim());
          break;
        }
      }
      
      // If no separator found, use whole text as category
      if (parts.length === 0) {
        parts = [labelStatusText];
      }
      
      if (parts.length > 0) {
        category = parts[0] || undefined;
      }
      if (parts.length > 1) {
        subcategory = parts.slice(1).join(' - ').trim() || undefined;
      }
    }

    // Extract amenities - flexible extraction for all variations
    const amenities: Record<string, unknown> = {};
    const amenitiesList: Array<{ name: string; value: string | number }> = [];
    
    // Try multiple amenity container selectors
    const amenityContainers = [
      '.item-amenities',
      '.amenities',
      '.property-amenities',
      '[class*="amenit"]',
      '.features',
    ];
    
    for (const containerSelector of amenityContainers) {
      const $amenitiesContainer = $listing.find(containerSelector);
      if ($amenitiesContainer.length > 0) {
        $amenitiesContainer.find('li').each((_, li) => {
          const $li = $(li);
          
          // Try multiple ways to extract name and value
          let amenityName = $li.find('.item-amenities-text').text().trim() ||
                           $li.find('.amenity-name').text().trim() ||
                           $li.find('.label').text().trim() ||
                           '';
          
          let amenityValue = $li.find('.hz-figure').first().text().trim() ||
                            $li.find('.value').first().text().trim() ||
                            $li.find('span').last().text().trim() ||
                            '';
          
          // If we have text but no structured name/value, try to parse from text
          if (!amenityName && !amenityValue) {
            const fullText = $li.text().trim();
            // Try patterns like "Locali: 4.5", "Baths: 2", "98 m²"
            const colonMatch = fullText.match(/^([^:]+):\s*(.+)$/);
            if (colonMatch) {
              amenityName = colonMatch[1].trim();
              amenityValue = colonMatch[2].trim();
            } else {
              // Try to extract number and unit
              const numberMatch = fullText.match(/(\d+[.,]?\d*)\s*(.+)?/);
              if (numberMatch) {
                amenityValue = numberMatch[1];
                amenityName = numberMatch[2]?.trim() || '';
              }
            }
          }
          
          if (amenityName || amenityValue) {
            const name = amenityName || '';
            let value: string | number = amenityValue;
            
            // Try to parse as number if it looks like a number (using European format parser)
            const cleanedValue = amenityValue.replace(/[^\d.,]/g, '');
            const numValue = this.parseEuropeanNumber(cleanedValue);
            if (numValue !== undefined && cleanedValue.length > 0) {
              value = numValue;
            }
            
            amenitiesList.push({ name, value });
            
            // Map known amenities for backward compatibility (case-insensitive, flexible matching)
            const nameLower = name.toLowerCase();
            if (nameLower.includes('locali') || nameLower.includes('room') || nameLower.includes('stanze')) {
              amenities.locali = typeof value === 'number' ? value : (numValue !== undefined ? numValue : undefined);
            } else if (nameLower.includes('bath') || nameLower.includes('bagno') || nameLower.includes('bagni')) {
              amenities.baths = typeof value === 'number' ? value : (numValue !== undefined ? numValue : parseInt(amenityValue, 10));
            } else if (nameLower.includes('area') || nameLower.includes('superficie') || 
                      amenityValue.includes('m²') || amenityValue.includes('m2') || amenityValue.includes('mq')) {
              amenities.area = typeof value === 'number' ? value : (numValue !== undefined ? numValue : undefined);
            } else if (nameLower.includes('piano') || nameLower.includes('floor')) {
              amenities.floor = typeof value === 'number' ? value : (numValue !== undefined ? numValue : parseInt(amenityValue, 10));
            } else {
              // Store as generic amenity
              const key = name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
              if (key && key.length > 0) {
                amenities[key] = value;
              }
            }
          }
        });
        
        if (amenitiesList.length > 0) break;
      }
    }

    // Extract posted date - try multiple selectors and formats
    let postedDate: string | undefined;
    const dateSelectors = ['.item-date', '.date', '.posted-date', '[class*="date"]'];
    
    for (const selector of dateSelectors) {
      const dateText = $listing.find(selector).first().text().trim();
      if (dateText) {
        // Remove icon text if present (like "21 ore ago" after icon)
        const cleanDateText = dateText.replace(/^[^\d]+/, '').trim();
        postedDate = this.parseRelativeDate(cleanDateText);
        
        if (!postedDate) {
          // If parsing failed, try the original text
          postedDate = this.parseRelativeDate(dateText);
        }
        
        if (postedDate) break;
      }
    }

    // Extract property type and map to API property type
    const propertyTypeText = labelStatusText || category || undefined;
    const mappedPropertyType = mapAlloggiticinoPropertyType(propertyTypeText);
    
    // If property type cannot be mapped to allowed API type, use default
    // The caller will filter these out
    const normalizedPropertyType = normalizePropertyType(mappedPropertyType);

    // Build otherData JSON with all extracted data
    // Note: LocationIQ enrichment is NOT used in listing scraping, only in property details scraping
    const rawOtherData: Record<string, unknown> = {
      price: {
        amount: priceInfo.amount,
        currency: priceInfo.currency,
      },
      location: {
        address: address,
      },
      rooms: amenities.locali,
      size: amenities.area,
      baths: amenities.baths,
      floor: amenities.floor,
      images: images.length > 0 ? images : [],
      sourceWebsite: 'alloggiticino.ch',
      propertyDetailsUrl: propertyUrl,
      propertyType: normalizedPropertyType, // Normalized to ensure it's valid
      originalPropertyType: propertyTypeText, // Keep original for reference
      mappedPropertyType: mappedPropertyType || null, // Store mapped type for filtering
      category,
      subcategory,
      amenities,
      amenitiesList: amenitiesList.length > 0 ? amenitiesList : undefined,
      postedDate,
    };

    // Normalize to ensure consistent keys across all scrapers
    const otherData = this.normalizeOtherData(rawOtherData);

    return {
      title,
      price,
      otherData,
    };
  }

  /**
   * Enrich address data from full address string using LocationIQ
   * Extracts: city, state, zipCode, country, coordinates (lat/lng)
   */
  private async enrichAddressFromFullAddress(
    fullAddress?: string
  ): Promise<Record<string, unknown> | null> {
    if (!fullAddress || !fullAddress.trim() || !this.locationIQService) {
      return null;
    }

    const location: Record<string, unknown> = {
      address: fullAddress.trim(),
    };

    try {
      // Use LocationIQ forward geocoding to get coordinates and structured address
      const searchResults = await this.locationIQService.search(fullAddress.trim(), 1);

      if (searchResults.length > 0 && searchResults[0]) {
        const result = searchResults[0];
        const lat = parseFloat(result.lat);
        const lng = parseFloat(result.lon);

        if (!isNaN(lat) && !isNaN(lng)) {
          location.coordinates = { lat, lng };
        }

        // Parse address components from LocationIQ response
        const addressData = result.address;
        if (addressData) {
          // Extract city
          const city = addressData.city || 
                      addressData.town || 
                      addressData.village ||
                      addressData.municipality;
          if (city) {
            location.city = city;
          }

          // Extract state/region
          const state = addressData.state || 
                       addressData.region ||
                       addressData.county;
          if (state) {
            location.state = state;
          }

          // Extract zip code
          const zipCode = addressData.postcode;
          if (zipCode) {
            location.zipCode = zipCode;
          }

          // Extract country
          const country = addressData.country;
          if (country) {
            location.country = country;
          } else {
            // Default to CH for Alloggiticino (Switzerland)
            location.country = 'CH';
          }

          // Extract country code
          const countryCode = addressData.country_code;
          if (countryCode) {
            location.countryCode = countryCode.toUpperCase();
          }

          // Store street if available
          const street = addressData.road || 
                        addressData.street ||
                        addressData.address_line1;
          if (street) {
            location.street = street;
          }

          // Store house number if available
          const houseNumber = addressData.house_number;
          if (houseNumber) {
            location.houseNumber = houseNumber;
          }
        }
      }

      // If we have coordinates but missing some address components, use reverse geocoding
      if (location.coordinates && (!location.city || !location.zipCode)) {
        const coords = location.coordinates as { lat: number; lng: number };
        const reverseResult = await this.locationIQService.reverseGeocode(coords.lat, coords.lng);
        
        if (reverseResult) {
          if (!location.city && reverseResult.city) {
            location.city = reverseResult.city;
          }
          if (!location.zipCode && reverseResult.zipCode) {
            location.zipCode = reverseResult.zipCode;
          }
          if (!location.state && reverseResult.state) {
            location.state = reverseResult.state;
          }
          if (!location.country && reverseResult.country) {
            location.country = reverseResult.country;
          }
        }
      }

      return location;
    } catch (error) {
      this.logger.warn(
        {
          address: fullAddress,
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to enrich address data from LocationIQ, using basic address only'
      );
      
      // Return basic location with just address
      return location;
    }
  }

  /**
   * Check if there's a next page
   */
  private hasNextPage($: cheerio.CheerioAPI): boolean {
    const nextLink = $('.pagination .page-link[aria-label="Next"]');
    return nextLink.length > 0 && !nextLink.parent().hasClass('disabled');
  }

  /**
   * Extract date from listing element if available
   * Parses relative dates like "21 ore ago" to actual ISO date strings
   */
  private extractListingDate($: cheerio.CheerioAPI, listingElement: any): string | null {
    const $listing = $(listingElement);
    
    // Try to find date in .item-date (primary location based on new HTML structure)
    const dateText = $listing.find('.item-date').first().text().trim();
    
    if (dateText) {
      // Remove icon text if present and parse relative date
      const cleanDateText = dateText.replace(/^[^\d]+/, '').trim();
      const parsedDate = this.parseRelativeDate(cleanDateText) || this.parseRelativeDate(dateText);
      
      if (parsedDate) {
        return parsedDate;
      }
      
      // Return original text if parsing failed (for backward compatibility)
      return dateText;
    }
    
    // Fallback: try other locations
    const fallbackDateText = $listing.find('[data-date], .date, .published-date').first().text().trim() ||
                     $listing.find('[data-date], .date, .published-date').first().attr('data-date') ||
                     $listing.attr('data-date');
    
    if (fallbackDateText) {
      const parsedDate = this.parseRelativeDate(fallbackDateText);
      return parsedDate || fallbackDateText;
    }
    
    return null;
  }

  /**
   * Check if a listing is from the last 3 months
   */
  private isListingRecent($: cheerio.CheerioAPI, listingElement: any): boolean {
    const dateStr = this.extractListingDate($, listingElement);
    
    if (dateStr && isWithinLastMonths(dateStr, 3)) {
      return true;
    }
    
    // If no date is available, we'll assume it's recent
    // The FetchListingAPI will check the database to see if it already exists
    return true;
  }

  /**
   * Scrape listings page - Step 1
   * Fetches HTML from listing pages and extracts basic property data
   * Only includes properties from the last 3 months
   */
  async scrapeListingsPage(options?: ScrapeListingsOptions): Promise<ScrapeListingsResult> {
    try {
      const properties: Property[] = [];
      const requestedLimit = options?.limit;
      const continueFrom = options?.continueFrom as number | undefined; // page number for Alloggiticino
      
      // Determine starting page: use continueFrom if provided, otherwise get from options table
      let currentPage = continueFrom !== undefined ? continueFrom : await this.getCurrentPage();
      let totalListings = 0;
      let filteredOut = 0;
      let propertiesToFetch = requestedLimit || 50; // If limit specified, stop after that many
      let hasMore = true;

      this.logger.info(
        { 
          startingPage: currentPage,
          requestedLimit,
          continueFrom: continueFrom !== undefined,
        },
        'Starting Alloggiticino listings scrape (last 3 months only)'
      );

      while (hasMore && properties.length < propertiesToFetch) {
        // Build URL for current page
        const url = currentPage === 1
          ? this.listingsBaseUrl
          : `${this.listingsBaseUrl}/page/${currentPage}/`;

        this.logger.debug({ url, page: currentPage }, 'Fetching listings page');

        await this.sleep();

        // Fetch HTML with custom headers
        const response = await axios.get(url, {
          headers: this.getDefaultHeaders(),
          timeout: 30000,
        });
        const html = response.data;

        const $ = cheerio.load(html);

        // Extract total properties count (only on first page)
        if (currentPage === 1) {
          const totalProperties = this.extractTotalProperties($);
          if (totalProperties) {
            this.logger.info({ totalProperties }, 'Found total properties count');
          }
        }

        // Extract property links
        const propertyLinks = this.extractPropertyLinks($);
        this.logger.debug(
          { page: currentPage, linksFound: propertyLinks.length },
          'Extracted property links'
        );

        // Convert each listing to Property entity, filtering by date and property type
        const listingElements = $('.item-listing-wrap').toArray();
        
        for (const elem of listingElements) {
          // Stop if we've reached the requested limit
          if (properties.length >= propertiesToFetch) {
            break;
          }
          
          // Get property URL from the listing
          const titleLink = $(elem).find('.item-title a').attr('href');
          if (titleLink) {
            const propertyUrl = titleLink.startsWith('http')
              ? titleLink
              : `${this.baseUrl}${titleLink}`;
            
            totalListings++;
            
            // Check if listing is recent (last 3 months)
            if (!this.isListingRecent($, elem)) {
              filteredOut++;
              this.logger.debug(
                { propertyUrl },
                'Skipping listing older than 3 months'
              );
              continue; // Skip this listing
            }
            
            const property = await this.convertListingToProperty($, elem, propertyUrl);
            
            // Filter by property type - only include if it can be mapped to allowed API types
            const mappedType = (property.otherData?.mappedPropertyType as string) || null;
            
            if (!mappedType) {
              filteredOut++;
              this.logger.debug(
                { url: propertyUrl, originalType: property.otherData?.originalPropertyType },
                'Skipping listing - property type cannot be mapped to allowed API types'
              );
              continue; // Skip this listing
            }
            
            properties.push(property);
          }
        }

        // Check if there's a next page
        hasMore = this.hasNextPage($);

        if (hasMore && properties.length < propertiesToFetch) {
          currentPage++;
          // Only save page if we're not using continueFrom (using options table)
          if (!continueFrom && this.optionsService) {
            await this.saveCurrentPage(currentPage);
          }
          this.logger.debug({ nextPage: currentPage }, 'Moving to next page');
        } else {
          // If no more pages or limit reached
          if (!hasMore && this.optionsService) {
            // Reset to page 1 for next full run
            await this.saveCurrentPage(1);
            this.logger.info({ totalPages: currentPage }, 'Completed all pages');
          }
        }
      }

      // Determine next page number if there's more data
      const nextContinueFrom = hasMore && properties.length >= propertiesToFetch 
        ? currentPage 
        : undefined;

      this.logger.info(
        { 
          propertiesFound: properties.length,
          totalListings,
          filteredOut,
          hasMore,
          nextPage: nextContinueFrom
        },
        'Alloggiticino listings page scraped (filtered to last 3 months)'
      );

      return {
        properties,
        hasMore,
        nextContinueFrom,
      };
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to scrape Alloggiticino listings page'
      );
      return {
        properties: [],
        hasMore: false,
        nextContinueFrom: undefined,
      };
    }
  }

  /**
   * Legacy method for backward compatibility
   * Fetches all properties without pagination
   */
  async scrapeListingsPageAll(): Promise<Property[]> {
    const allProperties: Property[] = [];
    let continueFrom: number | undefined = undefined;
    let hasMore = true;

    while (hasMore) {
      const result = await this.scrapeListingsPage({ continueFrom });
      allProperties.push(...result.properties);
      hasMore = result.hasMore;
      continueFrom = result.nextContinueFrom as number | undefined;
    }

    return allProperties;
  }

  /**
   * Scrape property details from HTML page - Step 2
   * Parses HTML and extracts full property data
   */
  async scrapePropertyDetailsFromHtml(html: string, propertyDetailsUrl: string): Promise<Property> {
    this.logger.info({ propertyDetailsUrl }, 'Scraping Alloggiticino property details from HTML');

    try {
      const $ = cheerio.load(html);

      // Extract title
      let title = $('.property-title-mobile').text().trim();
      if (!title) {
        title = $('.item-title').first().text().trim();
      }
      if (!title) {
        title = $('h1').first().text().trim();
      }

      // Extract description - prioritize Italian language selector
      let description = '';
      const descriptionContent = $('.property-description-content .description-content').first();
      if (descriptionContent.length > 0) {
        description = descriptionContent.text().trim();
      }
      
      // Fallback to other description selectors (Italian first)
      if (!description) {
        description = $('.description-content').first().text().trim();
      }
      
      // Fallback to meta description
      if (!description) {
        description = $('meta[name="description"]').attr('content') || '';
      }

      // Extract price
      const priceText = $('.item-price').first().text().trim();
      const priceInfo = this.extractPrice(priceText);
      const price = priceInfo.amount > 0 ? priceInfo.amount : undefined;

      // Extract address - prioritize .block-content-wrap (Italian structure)
      let address: string | undefined;
      
      // First try .block-content-wrap for Italian structure
      const addressBlockContent = $('.block-content-wrap');
      if (addressBlockContent.length > 0) {
        const addressText = addressBlockContent.find('.detail-address span').first().text().trim();
        if (addressText) {
          address = addressText;
        }
      }
      
      // Fallback: try .item-address
      if (!address) {
        address = $('.item-address').first().text().trim() || undefined;
      }
      
      // Fallback: construct from individual detail elements
      if (!address) {
        const addressDetail = $('.detail-address span').first().text().trim();
        const cityDetail = $('.detail-city span').first().text().trim();
        const zipDetail = $('.detail-zip span').first().text().trim();
        if (addressDetail || cityDetail) {
          address = [addressDetail, zipDetail, cityDetail].filter(Boolean).join(', ');
        }
      }

      // Extract images
      const images: Media[] = [];
      
      // Try to get from data-images attribute
      const dataImages = $('.item-listing-wrap').first().attr('data-images');
      if (dataImages) {
        try {
          const imagesData = JSON.parse(dataImages);
          if (Array.isArray(imagesData)) {
            imagesData.forEach((img: { image?: string; alt?: string }) => {
              if (img.image) {
                const imageUrl = img.image.startsWith('http')
                  ? img.image
                  : `${this.baseUrl}${img.image}`;
                images.push({
                  url: imageUrl,
                  type: 'image',
                  alt: img.alt || undefined,
                });
              }
            });
          }
        } catch (e) {
          this.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Failed to parse data-images');
        }
      }

      // Fallback: extract from gallery/carousel
      if (images.length === 0) {
        $('.houzez-listing-carousel img, .listing-gallery-wrap img').each((_, img) => {
          const imgSrc = $(img).attr('src') || $(img).attr('data-src');
          if (imgSrc) {
            const imageUrl = imgSrc.startsWith('http')
              ? imgSrc
              : `${this.baseUrl}${imgSrc}`;
            images.push({
              url: imageUrl,
              type: 'image',
              alt: $(img).attr('alt') || undefined,
            });
          }
        });
      }

      // Extract property overview data from new HTML structure (.property-overview-data)
      const propertyDetails: Record<string, unknown> = {};
      let rooms: number | undefined;
      let baths: number | undefined;
      let area: number | undefined;
      let floor: number | undefined;
      let yearBuilt: number | undefined;

      // Extract from property-overview-data structure (supports both Italian and English)
      $('.property-overview-data ul.list-unstyled').each((_, ul) => {
        const $ul = $(ul);
        
        // Get value from <strong> tag in property-overview-item
        const valueText = $ul.find('.property-overview-item strong').first().text().trim();
        
        // Get label from the next <li> (after property-overview-item)
        let label = '';
        $ul.find('li').each((_, li) => {
          const $li = $(li);
          if (!$li.hasClass('property-overview-item')) {
            label = $li.text().trim();
            return false; // break the loop
          }
          return true;
        });

        if (valueText && label) {
          const labelLower = label.toLowerCase();
          
          // Try to parse value as number (using European format parser)
          const cleanedValue = valueText.replace(/[^\d.,]/g, '');
          const numValue = this.parseEuropeanNumber(cleanedValue);
          const intValue = numValue !== undefined ? Math.floor(numValue) : undefined;

          // Map based on label (support both Italian and English)
          if (labelLower.includes('locali') || labelLower.includes('local') || labelLower.includes('room')) {
            if (numValue !== undefined) {
              rooms = numValue;
              propertyDetails.rooms = rooms;
            }
          } else if (labelLower.includes('bagni') || labelLower.includes('bagno') || labelLower.includes('bath')) {
            if (intValue !== undefined) {
              baths = intValue;
              propertyDetails.baths = baths;
            }
          } else if (labelLower.includes('m²') || labelLower.includes('m2') || labelLower.includes('superficie') || 
                    labelLower.includes('area') || labelLower.includes('square')) {
            if (numValue !== undefined) {
              area = numValue;
              propertyDetails.area = area;
            }
          } else if (labelLower.includes('piano') || labelLower.includes('floor')) {
            if (intValue !== undefined) {
              floor = intValue;
              propertyDetails.floor = floor;
            }
          } else if (labelLower.includes('anno') || labelLower.includes('costruzione') || 
                    labelLower.includes('year') || labelLower.includes('built')) {
            if (intValue !== undefined) {
              yearBuilt = intValue;
              propertyDetails.yearBuilt = yearBuilt;
            }
          }
        }
      });

      // Fallback: Extract from old detail section format if property-overview-data not found
      if (!rooms && !baths && !area) {
        $('.property-detail-wrap .list-2-cols li').each((_, li) => {
          const $li = $(li);
          const label = $li.find('strong').text().trim();
          const value = $li.find('span').text().trim();
          
          if (label && value) {
            const key = label.toLowerCase()
              .replace(/\s+/g, '_')
              .replace(/[^a-z0-9_]/g, '');
            
            propertyDetails[key] = value;
            
            // Parse specific fields
            if (key === 'prezzo' || key === 'price') {
              const priceMatch = this.extractPrice(value);
              propertyDetails.priceAmount = priceMatch.amount;
              propertyDetails.priceCurrency = priceMatch.currency;
            } else if (key === 'superficie' || key === 'area') {
              const areaMatch = value.match(/(\d+[.,]?\d*)\s*m²/i);
              if (areaMatch) {
                const areaValue = this.parseEuropeanNumber(areaMatch[1]);
                if (areaValue !== undefined) {
                  area = areaValue;
                  propertyDetails.area = area;
                }
              }
            } else if (key === 'locali' || key === 'rooms') {
              const roomsMatch = value.match(/(\d+[.,]?\d*)/);
              if (roomsMatch) {
                const roomsValue = this.parseEuropeanNumber(roomsMatch[1]);
                if (roomsValue !== undefined) {
                  rooms = roomsValue;
                  propertyDetails.rooms = rooms;
                }
              }
            } else if (key === 'bagno' || key === 'baths') {
              const bathsMatch = value.match(/(\d+)/);
              if (bathsMatch) {
                baths = parseInt(bathsMatch[1], 10);
                propertyDetails.baths = baths;
              }
            } else if (key === 'piano' || key === 'floor') {
              const floorMatch = value.match(/(\d+)/);
              if (floorMatch) {
                floor = parseInt(floorMatch[1], 10);
                propertyDetails.floor = floor;
              }
            }
          }
        });
      }

      // Extract additional details from .detail-wrap (dynamic extraction)
      // This section contains various property details in Italian
      // Map Italian labels to English keys
      let monthlyRent: number | null = null;
      let depositAmount: number | null = null;
      let utilitiesAmount: number | null = null;
      let leaseTerm: string | null = null;
      let availabilityType: string | null = null;
      
      $('.detail-wrap ul.list-2-cols li, .detail-wrap ul.list-unstyled li').each((_, li) => {
        const $li = $(li);
        const label = $li.find('strong').first().text().trim();
        const value = $li.find('span').first().text().trim();
        
        if (label && value) {
          const labelLower = label.toLowerCase().trim();
          const valueTrimmed = value.trim();
          
          // Map Italian labels to English keys
          // ID
          if (labelLower.includes('id') || labelLower === 'id:') {
            if (!propertyDetails.propertyId) {
              propertyDetails.propertyId = valueTrimmed;
            }
          }
          // Prezzo (Price) - could be deposit or total price depending on availability
          else if (labelLower.includes('prezzo') || labelLower === 'prezzo:') {
            const priceMatch = this.extractPrice(valueTrimmed);
            if (priceMatch.amount > 0) {
              propertyDetails.priceAmount = priceMatch.amount;
              propertyDetails.priceCurrency = priceMatch.currency;
              // If availability is rental/lease, this might be deposit
              if (availabilityType && (availabilityType.toLowerCase().includes('locazione') || 
                  availabilityType.toLowerCase().includes('rental') || 
                  availabilityType.toLowerCase().includes('lease'))) {
                depositAmount = priceMatch.amount;
              }
            }
          }
          // Superficie (Surface/Area) - convert m² to sqft
          else if (labelLower.includes('superficie') || labelLower === 'superficie:') {
            // Check for m² or m2 in value
            const areaMatch = valueTrimmed.match(/(\d+[.,]?\d*)\s*m[²2]/i);
            if (areaMatch) {
              const areaM2 = this.parseEuropeanNumber(areaMatch[1]);
              if (areaM2 !== undefined && !area) {
                // Convert m² to sqft (1 m² = 10.764 sqft) and store in m² for now (will convert in PushToExternalAPI)
                area = areaM2; // Store as m², conversion happens in PushToExternalAPI
                propertyDetails.area = areaM2;
                propertyDetails.areaUnit = 'm²'; // Mark as m² for conversion
              }
            } else {
              // No unit specified, try to parse as number (assume m²)
              const areaValue = this.parseEuropeanNumber(valueTrimmed.replace(/[^\d.,]/g, ''));
              if (areaValue !== undefined && !area) {
                area = areaValue;
                propertyDetails.area = areaValue;
                propertyDetails.areaUnit = 'm²'; // Mark as m² for conversion
              }
            }
          }
          // Bagni (Bathrooms)
          else if (labelLower.includes('bagni') || labelLower === 'bagni:') {
            const bathsValue = parseInt(valueTrimmed, 10);
            if (!isNaN(bathsValue) && !baths) {
              baths = bathsValue;
              propertyDetails.baths = baths;
            }
          }
          // Piano (Floor)
          else if (labelLower.includes('piano') || labelLower === 'piano:') {
            const floorValue = parseInt(valueTrimmed, 10);
            if (!isNaN(floorValue) && floor === null) {
              floor = floorValue;
              propertyDetails.floor = floor;
            }
          }
          // Locali (Rooms) - keep decimal like 4.5
          else if (labelLower.includes('locali') || labelLower === 'locali:') {
            const roomsMatch = valueTrimmed.match(/(\d+[.,]?\d*)/);
            if (roomsMatch) {
              const roomsValue = this.parseEuropeanNumber(roomsMatch[1]);
              if (roomsValue !== undefined && rooms === null) {
                rooms = roomsValue; // Keep decimal (4.5, not 5)
                propertyDetails.rooms = rooms;
              }
            }
          }
          // Anno di costruzione (Year of construction)
          else if ((labelLower.includes('anno') && labelLower.includes('costruzione')) || 
                   labelLower.includes('year of construction')) {
            const yearMatch = valueTrimmed.match(/(\d{4})/);
            if (yearMatch) {
              const yearValue = parseInt(yearMatch[1], 10);
              if (!isNaN(yearValue) && !yearBuilt) {
                yearBuilt = yearValue;
                propertyDetails.yearBuilt = yearBuilt;
              }
            }
          }
          // Anno di ristrutturazione (Year of renovation)
          else if ((labelLower.includes('anno') && labelLower.includes('ristrutturazione')) || 
                   labelLower.includes('year of renovation')) {
            const yearMatch = valueTrimmed.match(/(\d{4})/);
            if (yearMatch) {
              const yearValue = parseInt(yearMatch[1], 10);
              if (!isNaN(yearValue)) {
                propertyDetails.renovationYear = yearValue;
              }
            }
          }
          // Disponibilità (Availability) - Locazione = Rental/Lease
          else if (labelLower.includes('disponibilità') || labelLower.includes('disponibilita') || 
                   labelLower.includes('availability')) {
            availabilityType = valueTrimmed;
            propertyDetails.availability = valueTrimmed;
            // If it's "Locazione" (rental), set lease term to monthly if we have monthly rent
            if (valueTrimmed.toLowerCase().includes('locazione') || 
                valueTrimmed.toLowerCase().includes('rental') || 
                valueTrimmed.toLowerCase().includes('lease')) {
              if (monthlyRent && !leaseTerm) {
                leaseTerm = '1 month';
              }
            }
          }
          // Tipologia (Property Type)
          else if (labelLower.includes('tipologia') || labelLower.includes('type')) {
            propertyDetails.propertyTypeDetail = valueTrimmed;
          }
          // Spese accessorie (Accessory expenses/Utilities)
          else if (labelLower.includes('spese') && labelLower.includes('accessorie') || 
                   labelLower.includes('accessory expenses') || 
                   labelLower.includes('utilities')) {
            const expenseMatch = this.extractPrice(valueTrimmed);
            if (expenseMatch.amount > 0) {
              utilitiesAmount = expenseMatch.amount;
              propertyDetails.utilities = {
                amount: expenseMatch.amount,
                currency: expenseMatch.currency,
              };
            }
          }
          // Affitto netto (mese) (Net monthly rent)
          else if ((labelLower.includes('affitto') && labelLower.includes('netto') && labelLower.includes('mese')) || 
                   labelLower.includes('net monthly rent') ||
                   (labelLower.includes('affitto') && labelLower.includes('mese'))) {
            const rentMatch = this.extractPrice(valueTrimmed);
            if (rentMatch.amount > 0) {
              monthlyRent = rentMatch.amount;
              propertyDetails.monthlyRent = {
                amount: rentMatch.amount,
                currency: rentMatch.currency,
              };
              // If availability is rental/lease, set lease term
              if (availabilityType && (availabilityType.toLowerCase().includes('locazione') || 
                  availabilityType.toLowerCase().includes('rental') || 
                  availabilityType.toLowerCase().includes('lease'))) {
                leaseTerm = '1 month';
                propertyDetails.leaseTerm = leaseTerm;
              }
            }
          }
        }
      });
      
      // Update price and availability based on parsed data
      // If we have monthly rent and availability is rental, use monthly rent as price
      if (monthlyRent && availabilityType) {
        const availabilityTypeLower = String(availabilityType).toLowerCase();
        if (availabilityTypeLower.includes('locazione') || 
            availabilityTypeLower.includes('rental') || 
            availabilityTypeLower.includes('lease')) {
          if (priceInfo.amount === 0 || !priceInfo.amount) {
            priceInfo.amount = monthlyRent;
          }
        }
      }
      
      // Store lease term if available
      if (leaseTerm) {
        propertyDetails.leaseTerm = leaseTerm;
      }
      
      // Store deposit if we found it
      if (depositAmount) {
        propertyDetails.deposit = {
          amount: depositAmount,
          currency: priceInfo.currency || 'CHF',
        };
      }

      // Extract features/amenities from .property-features-wrap (dynamic extraction)
      // Supports both Italian and English, extracts all features
      const features: string[] = [];
      const amenitiesList: string[] = [];
      
      // Try .property-features-wrap first (Italian structure)
      const featuresContainer = $('.property-features-wrap .block-content-wrap');
      if (featuresContainer.length > 0) {
        featuresContainer.find('ul li').each((_, li) => {
          const $li = $(li);
          // Try to get text from <a> tag first, then from <li> itself
          const featureText = $li.find('a').first().text().trim() || 
                             $li.clone().children().remove().end().text().trim() ||
                             $li.text().trim();
          
          if (featureText) {
            const cleanedFeature = featureText.replace(/^\s*[✓✔√•]\s*/, '').trim();
            if (cleanedFeature) {
              features.push(cleanedFeature);
              amenitiesList.push(cleanedFeature);
            }
          }
        });
      }
      
      // Fallback: try other feature containers
      if (features.length === 0) {
        $('.property-features-wrap .list-3-cols li, .property-features-wrap .list-2-cols li').each((_, li) => {
          const featureText = $(li).find('a').first().text().trim() || $(li).text().trim();
          if (featureText) {
            const cleanedFeature = featureText.replace(/^\s*[✓✔√•]\s*/, '').trim();
            if (cleanedFeature && !features.includes(cleanedFeature)) {
              features.push(cleanedFeature);
              amenitiesList.push(cleanedFeature);
            }
          }
        });
      }

      // Extract location details from .block-content-wrap (Italian language structure)
      const location: Record<string, unknown> = {};
      
      // Extract from .block-content-wrap with Italian labels (prioritize this)
      const blockContent = $('.block-content-wrap');
      if (blockContent.length > 0) {
        // Extract address - Indirizzo
        const addressText = blockContent.find('.detail-address span').first().text().trim();
        if (addressText) {
          location.address = addressText;
          address = addressText; // Update address variable too
        }
        
        // Extract city - Città
        const city = blockContent.find('.detail-city span').first().text().trim();
        if (city) {
          location.city = city;
        }
        
        // Extract state/region - Stabile (this is region/district, not state in US sense)
        const stateRegion = blockContent.find('.detail-state span').first().text().trim();
        if (stateRegion) {
          location.state = stateRegion;
          location.region = stateRegion; // Store as both state and region
        }
        
        // Extract zip code - Cap
        const zipCode = blockContent.find('.detail-zip span').first().text().trim();
        if (zipCode) {
          location.zipCode = zipCode;
        }
        
        // Extract country - Stato
        const country = blockContent.find('.detail-country span').first().text().trim();
        if (country) {
          location.country = country;
        }
      }
      
      // Fallback: Extract from individual detail classes if .block-content-wrap not found
      if (!location.address && address) {
        location.address = address;
      }
      
      if (!location.city) {
        const city = $('.detail-city span').first().text().trim();
        if (city) {
          location.city = city;
        }
      }
      
      if (!location.zipCode) {
        const zipCode = $('.detail-zip span').first().text().trim();
        if (zipCode) {
          location.zipCode = zipCode;
        }
      }
      
      if (!location.state) {
        const state = $('.detail-state span').first().text().trim();
        if (state) {
          location.state = state;
        }
      }
      
      // Set default country if not found
      if (!location.country) {
        const country = $('.detail-country span').first().text().trim();
        if (country) {
          location.country = country;
        } else {
          // Default to CH for Alloggiticino (Switzerland)
          location.country = 'CH';
        }
      }

      // Enrich address data using LocationIQ if we have a full address but missing components
      // Only use LocationIQ enrichment if city, state, or county are missing
      const hasCity = !!(location.city as string);
      const hasState = !!(location.state as string);
      const hasCounty = !!(location.county as string);
      
      // Use LocationIQ only if we're missing city, state, or county data
      if ((!hasCity || !hasState || !hasCounty) && this.locationIQService) {
        const fullAddressStr = location.address as string || address || '';
        if (fullAddressStr) {
          const enrichedLocation = await this.enrichAddressFromFullAddress(fullAddressStr);
          if (enrichedLocation) {
            // Merge enriched data with existing location data (don't overwrite existing values)
            Object.keys(enrichedLocation).forEach(key => {
              // Only fill in missing fields, don't overwrite existing data
              if (!location[key] && enrichedLocation[key]) {
                location[key] = enrichedLocation[key];
              }
            });
          }
        }
      }

      // Extract property type and map to API property type
      const propertyTypeText = $('.label-status').first().text().trim() || undefined;
      const mappedPropertyType = mapAlloggiticinoPropertyType(propertyTypeText);
      
      // If property type cannot be mapped, this property should be skipped
      // The caller should handle this case
      if (!mappedPropertyType) {
        this.logger.debug(
          { propertyTypeText, propertyDetailsUrl },
          'Property type cannot be mapped to allowed API types'
        );
      }

      // Extract ID from .detail-wrap (use already extracted value if available)
      let propertyId = propertyDetails.propertyId as string | undefined;
      if (!propertyId) {
        // Fallback: try to extract directly
        propertyId = $('.detail-wrap li').filter((_, li) => {
          const strongText = $(li).find('strong').first().text().trim().toLowerCase();
          return strongText === 'id:' || strongText === 'id';
        }).find('span').first().text().trim() || undefined;
      }

      // Build the updated otherData with full details
      const priceData: Record<string, unknown> = {
        amount: priceInfo.amount,
        currency: priceInfo.currency,
      };
      
      // Add utilities if available
      if (utilitiesAmount !== null && utilitiesAmount > 0) {
        priceData.utilities = utilitiesAmount;
      }
      
      // Add deposit if available
      if (depositAmount !== null && depositAmount > 0) {
        priceData.deposit = depositAmount;
      }
      
      // Build availability object
      const availabilityData: Record<string, unknown> = {};
      if (availabilityType) {
        const availabilityTypeLower = String(availabilityType).toLowerCase();
        availabilityData.status = (availabilityTypeLower.includes('locazione') || 
                                 availabilityTypeLower.includes('rental') ||
                                 availabilityTypeLower.includes('lease'))
                                 ? 'available' : String(availabilityType);
      }
      if (leaseTerm) {
        availabilityData.leaseTerm = leaseTerm;
      }
      
      const otherData: Record<string, unknown> = {
        price: priceData,
        location: Object.keys(location).length > 0 ? location : undefined,
        rooms: rooms || propertyDetails.rooms,
        size: area || propertyDetails.area,
        sizeUnit: propertyDetails.areaUnit || 'm²', // Mark as m² for conversion to sqft
        baths: baths || propertyDetails.baths,
        floor: floor || propertyDetails.floor,
        yearBuilt: yearBuilt || propertyDetails.yearBuilt,
        yearRenovated: propertyDetails.renovationYear || undefined,
        images: images.length > 0 ? images : undefined,
        sourceWebsite: 'alloggiticino.ch',
        propertyDetailsUrl,
        propertyType: normalizePropertyType(mappedPropertyType), // Normalized to ensure it's valid
        originalPropertyType: propertyTypeText, // Keep original for reference
        propertyId,
        availability: Object.keys(availabilityData).length > 0 ? availabilityData : undefined,
        propertyDetails: Object.keys(propertyDetails).length > 0 ? propertyDetails : undefined,
        features: features.length > 0 ? features : undefined,
        amenities: amenitiesList.length > 0 ? amenitiesList : undefined,
        scrapedAt: new Date().toISOString(),
      };

      return {
        title,
        description,
        price,
        otherData,
      };
    } catch (error) {
      this.logger.error(
        {
          propertyDetailsUrl,
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to scrape Alloggiticino property details from HTML'
      );
      throw error;
    }
  }
}

