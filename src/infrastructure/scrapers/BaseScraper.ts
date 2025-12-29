import type { IScraper } from '../../domain/interfaces/IScraper.js';
import type { Property } from '../../domain/entities/Property.js';
import { HttpClient } from '../../utils/http.js';
import type { Logger } from 'pino';
import { config } from '../../config/index.js';

export abstract class BaseScraper implements IScraper {
  protected httpClient: HttpClient;

  constructor(protected readonly logger: Logger) {
    this.httpClient = new HttpClient(logger);
  }

  abstract scrapeListingsPage(): Promise<Property[]>;
  abstract scrapePropertyDetailsFromHtml(html: string, propertyDetailsUrl: string): Promise<Property>;
  abstract supports(url: string): boolean;
  abstract getBaseUrl(): string;

  protected async sleep(ms: number = config.scraping.crawlDelayMs): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  protected extractPrice(priceText: string): { amount: number; currency: string } {
    // Remove all non-digit characters except decimal point
    const cleaned = priceText.replace(/[^\d.,]/g, '');
    // Replace comma with dot for decimal
    const normalized = cleaned.replace(',', '.');
    const amount = parseFloat(normalized) || 0;

    // Detect currency
    let currency = 'CHF';
    if (priceText.includes('€') || priceText.includes('EUR')) {
      currency = 'EUR';
    } else if (priceText.includes('$') || priceText.includes('USD')) {
      currency = 'USD';
    }

    return { amount, currency };
  }

  protected extractNumber(text: string): number | undefined {
    const match = text.match(/(\d+[.,]?\d*)/);
    if (!match) return undefined;
    return parseFloat(match[1].replace(',', '.'));
  }
}


