import type { Property } from '../entities/Property.js';

export interface ScrapeResult {
  properties: Property[];
  nextPageUrl?: string;
  hasMore: boolean;
}

export interface ScrapeListingsOptions {
  /**
   * Maximum number of properties to fetch in this call
   * If not specified, fetches all available properties
   */
  limit?: number;
  
  /**
   * For pagination - continues from where it left off
   * Each scraper can use this to track their internal state (e.g., page number, offset)
   */
  continueFrom?: unknown; // Scraper-specific state (page number, offset, etc.)
}

export interface ScrapeListingsResult {
  properties: Property[];
  /**
   * Indicates if there are more properties available to fetch
   */
  hasMore: boolean;
  /**
   * Scraper-specific state to continue from next time
   * Can be page number, offset, cursor, etc.
   */
  nextContinueFrom?: unknown;
}

export interface IScraper {
  /**
   * Scrapes a listings page (main listing API) - Step 1
   * Returns basic property data that will be stored in properties table
   * 
   * @param options Optional pagination options (limit, continueFrom)
   * @returns Properties and pagination info
   */
  scrapeListingsPage(options?: ScrapeListingsOptions): Promise<ScrapeListingsResult>;
  
  /**
   * Legacy method - for backward compatibility
   * Fetches all properties (calls scrapeListingsPage with no limit)
   */
  scrapeListingsPageAll?(): Promise<Property[]>;

  /**
   * Scrapes property details from HTML page - Step 2
   * Fetches HTML from property details URL and extracts full property data
   */
  scrapePropertyDetailsFromHtml(html: string, propertyDetailsUrl: string): Promise<Property>;

  /**
   * Checks if scraper supports the given URL
   */
  supports(url: string): boolean;

  /**
   * Gets the base URL for the website
   */
  getBaseUrl(): string;
}


