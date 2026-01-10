import type { IScraper, ScrapeListingsOptions, ScrapeListingsResult } from '../../domain/interfaces/IScraper.js';
import type { Property } from '../../domain/entities/Property.js';
import { HttpClient } from '../../utils/http.js';
import type { Logger } from 'pino';
import { config } from '../../config/index.js';

export abstract class BaseScraper implements IScraper {
  protected httpClient: HttpClient;

  constructor(protected readonly logger: Logger) {
    this.httpClient = new HttpClient(logger);
  }

  abstract scrapeListingsPage(options?: ScrapeListingsOptions): Promise<ScrapeListingsResult>;
  abstract scrapePropertyDetailsFromHtml(html: string, propertyDetailsUrl: string): Promise<Property>;
  abstract supports(url: string): boolean;
  abstract getBaseUrl(): string;

  protected async sleep(ms: number = config.scraping.crawlDelayMs): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  protected extractPrice(priceText: string): { amount: number; currency: string } {
    // Remove all non-digit characters except decimal point and comma
    let cleaned = priceText.replace(/[^\d.,]/g, '').trim();
    
    // Handle European number format (dots as thousand separators, comma as decimal)
    // Examples: "1.159" = 1159, "1.159,50" = 1159.50, "1,159" = 1.159 (ambiguous, treat as decimal)
    
    let amount = 0;
    
    if (cleaned) {
      // Check if we have both comma and dot
      const hasComma = cleaned.includes(',');
      const hasDot = cleaned.includes('.');
      
      if (hasComma && hasDot) {
        // European format: "1.234,56" = 1234.56 (dot = thousand separator, comma = decimal)
        // Remove dots (thousand separators), replace comma with dot for decimal
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
        amount = parseFloat(cleaned) || 0;
      } else if (hasDot && !hasComma) {
        // Could be European (1.234 = 1234) or American (1.234 = 1.234)
        // Check if there are 3 digits after the last dot (likely thousand separator)
        const parts = cleaned.split('.');
        if (parts.length === 2 && parts[1].length === 3) {
          // European format: "1.234" = 1234 (thousand separator)
          cleaned = cleaned.replace(/\./g, '');
          amount = parseInt(cleaned, 10) || 0;
        } else if (parts.length > 2) {
          // Multiple dots = definitely European format (thousand separators)
          // Example: "1.234.567" = 1234567
          cleaned = cleaned.replace(/\./g, '');
          amount = parseInt(cleaned, 10) || 0;
        } else {
          // Single dot with < 3 digits after = decimal point (American format)
          // Example: "1.23" = 1.23
          amount = parseFloat(cleaned) || 0;
        }
      } else if (hasComma && !hasDot) {
        // Could be European decimal (1,50 = 1.50) or thousand separator (1,234 = ambiguous)
        // If comma followed by exactly 2 digits at the end, it's likely a decimal separator
        const commaMatch = cleaned.match(/^(.+),(\d{1,2})$/);
        if (commaMatch && commaMatch[2].length <= 2) {
          // European decimal format: "1,50" = 1.50
          cleaned = cleaned.replace(',', '.');
          amount = parseFloat(cleaned) || 0;
        } else {
          // Ambiguous: treat as decimal separator for safety
          cleaned = cleaned.replace(',', '.');
          amount = parseFloat(cleaned) || 0;
        }
      } else {
        // No separators, just digits
        amount = parseInt(cleaned, 10) || 0;
      }
    }

    // Detect currency
    let currency = 'CHF';
    if (priceText.includes('€') || priceText.includes('EUR')) {
      currency = 'EUR';
    } else if (priceText.includes('$') || priceText.includes('USD')) {
      currency = 'USD';
    } else if (priceText.includes('CHF') || priceText.includes('CHF')) {
      currency = 'CHF';
    }

    return { amount, currency };
  }

  /**
   * Parse European number format string to number
   * Handles formats like: "1.159" = 1159, "1.159,50" = 1159.50, "1,50" = 1.50
   */
  protected parseEuropeanNumber(text: string): number | undefined {
    if (!text) return undefined;
    
    // Remove all non-digit characters except decimal point and comma
    let cleaned = text.replace(/[^\d.,]/g, '').trim();
    if (!cleaned) return undefined;
    
    const hasComma = cleaned.includes(',');
    const hasDot = cleaned.includes('.');
    
    if (hasComma && hasDot) {
      // European format: "1.234,56" = 1234.56 (dot = thousand separator, comma = decimal)
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      return parseFloat(cleaned);
    } else if (hasDot && !hasComma) {
      // Check if European thousand separator
      const parts = cleaned.split('.');
      if (parts.length === 2 && parts[1].length === 3) {
        // European format: "1.234" = 1234 (thousand separator)
        cleaned = cleaned.replace(/\./g, '');
        return parseInt(cleaned, 10);
      } else if (parts.length > 2) {
        // Multiple dots = European format (thousand separators)
        // Example: "1.234.567" = 1234567
        cleaned = cleaned.replace(/\./g, '');
        return parseInt(cleaned, 10);
      } else {
        // Single dot with < 3 digits after = decimal point
        return parseFloat(cleaned);
      }
    } else if (hasComma && !hasDot) {
      // Could be European decimal or ambiguous
      const commaMatch = cleaned.match(/^(.+),(\d{1,2})$/);
      if (commaMatch && commaMatch[2].length <= 2) {
        // European decimal format: "1,50" = 1.50
        cleaned = cleaned.replace(',', '.');
        return parseFloat(cleaned);
      }
      // Ambiguous: treat as decimal separator
      cleaned = cleaned.replace(',', '.');
      return parseFloat(cleaned);
    } else {
      // No separators, just digits
      return parseInt(cleaned, 10);
    }
  }

  protected extractNumber(text: string): number | undefined {
    const match = text.match(/(\d+[.,]?\d*)/);
    if (!match) return undefined;
    return this.parseEuropeanNumber(match[1]);
  }

  /**
   * Normalize otherData structure to ensure consistent keys across all scrapers
   * This ensures that regardless of source website naming, all data is stored with the same keys
   * 
   * Standard keys:
   * - price: { amount, currency, utilities?, deposit? }
   * - location: { address?, city?, state?, zipCode?, country?, coordinates?: { lat, lng } }
   * - rooms, size, sizeUnit?, baths, floor, yearBuilt, yearRenovated
   * - images, sourceWebsite, propertyDetailsUrl
   * - propertyType, originalPropertyType?, propertyId?
   * - availability?: { status, leaseTerm?, availableFrom? }
   * - amenities?, features?, postedDate?
   * - scraper-specific data can be nested (e.g., flatfoxData, alloggiticinoData)
   */
  protected normalizeOtherData(data: Record<string, unknown>): Record<string, unknown> {
    const normalized: Record<string, unknown> = {};

    // Price structure - standardize to { amount, currency, utilities?, deposit? }
    if (data.price) {
      const price = data.price as Record<string, unknown>;
      normalized.price = {
        amount: price.amount || 0,
        currency: price.currency || 'CHF',
        utilities: price.utilities || price.rentCharges || undefined,
        deposit: price.deposit || undefined,
        // Keep scraper-specific price fields nested
        ...(price.rentNet ? { rentNet: price.rentNet } : {}),
        ...(price.rentGross ? { rentGross: price.rentGross } : {}),
        ...(price.priceDisplay ? { priceDisplay: price.priceDisplay } : {}),
        ...(price.priceDisplayType ? { priceDisplayType: price.priceDisplayType } : {}),
        ...(price.priceUnit ? { priceUnit: price.priceUnit } : {}),
      };
    }

    // Location structure - standardize to { address?, city?, state?, zipCode?, country?, coordinates?: { lat, lng } }
    if (data.location) {
      const location = data.location as Record<string, unknown>;
      normalized.location = {
        address: location.address || undefined,
        city: location.city || undefined,
        state: location.state || undefined,
        zipCode: location.zipCode || location.zip_code || undefined,
        country: location.country || undefined,
        coordinates: location.coordinates || 
                     (location.latitude && location.longitude 
                       ? { lat: location.latitude, lng: location.longitude }
                       : undefined) ||
                     undefined,
      };
    }

    // Standard property fields - use consistent keys
    if (data.rooms !== undefined) normalized.rooms = data.rooms;
    if (data.size !== undefined) normalized.size = data.size;
    if (data.sizeUnit !== undefined) normalized.sizeUnit = data.sizeUnit;
    if (data.baths !== undefined) normalized.baths = data.baths;
    if (data.floor !== undefined) normalized.floor = data.floor;
    if (data.yearBuilt !== undefined) normalized.yearBuilt = data.yearBuilt;
    if (data.yearRenovated !== undefined) normalized.yearRenovated = data.yearRenovated;

    // Media and URLs
    if (data.images !== undefined) normalized.images = data.images;
    if (data.sourceWebsite !== undefined) normalized.sourceWebsite = data.sourceWebsite;
    if (data.propertyDetailsUrl !== undefined) normalized.propertyDetailsUrl = data.propertyDetailsUrl;

    // Property type and identification
    if (data.propertyType !== undefined) normalized.propertyType = data.propertyType;
    if (data.originalPropertyType !== undefined) normalized.originalPropertyType = data.originalPropertyType;
    if (data.propertyId !== undefined) normalized.propertyId = data.propertyId;

    // Availability
    if (data.availability !== undefined) normalized.availability = data.availability;

    // Additional fields
    if (data.amenities !== undefined) normalized.amenities = data.amenities;
    if (data.features !== undefined) normalized.features = data.features;
    if (data.postedDate !== undefined) normalized.postedDate = data.postedDate;
    if (data.category !== undefined) normalized.category = data.category;
    if (data.subcategory !== undefined) normalized.subcategory = data.subcategory;

    // Scraper-specific data - keep nested but with consistent naming
    if (data.flatfoxData !== undefined) normalized.flatfoxData = data.flatfoxData;
    if (data.propertyDetails !== undefined) normalized.propertyDetails = data.propertyDetails;
    if (data.amenitiesList !== undefined) normalized.amenitiesList = data.amenitiesList;
    if (data.scrapedAt !== undefined) normalized.scrapedAt = data.scrapedAt;

    // Preserve any other fields that don't conflict
    Object.keys(data).forEach(key => {
      if (!normalized.hasOwnProperty(key) && 
          !['price', 'location', 'rooms', 'size', 'sizeUnit', 'baths', 'floor', 
            'yearBuilt', 'yearRenovated', 'images', 'sourceWebsite', 'propertyDetailsUrl',
            'propertyType', 'originalPropertyType', 'propertyId', 'availability',
            'amenities', 'features', 'postedDate', 'category', 'subcategory',
            'flatfoxData', 'propertyDetails', 'amenitiesList', 'scrapedAt'].includes(key)) {
        normalized[key] = data[key];
      }
    });

    return normalized;
  }
}


