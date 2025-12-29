import type { Property } from '../entities/Property.js';

export interface ScrapeResult {
  properties: Property[];
  nextPageUrl?: string;
  hasMore: boolean;
}

export interface IScraper {
  /**
   * Scrapes a listings page (main listing API) - Step 1
   * Returns basic property data that will be stored in properties table
   */
  scrapeListingsPage(): Promise<Property[]>;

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


