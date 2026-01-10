import type { InitialScraping, InitialScrapingStatus } from '../entities/InitialScraping.js';

export interface IInitialScrapingRepository {
  create(data: {
    fk?: number | null;
    scraper?: string; // Scraper identifier (flatfox, alloggiticino, etc.)
    otherData: Record<string, unknown>;
    status?: InitialScrapingStatus;
    uniqueKey?: string | null;
    uniqueValue?: string | null;
  }): Promise<InitialScraping>;

  findByUniqueKey(uniqueKey: string, uniqueValue: string, scraper?: string): Promise<InitialScraping | null>;

  findByStatus(status: InitialScrapingStatus, limit?: number, offset?: number, scraper?: string): Promise<InitialScraping[]>;

  updateStatus(id: number, status: InitialScrapingStatus): Promise<InitialScraping>;

  updateFk(id: number, fk: number): Promise<InitialScraping>;

  findById(id: number): Promise<InitialScraping | null>;

  /**
   * Bulk update error status (2) to pending (0)
   * @param limit - Maximum number of entries to update
   * @returns Number of entries updated
   */
  bulkUpdateErrorToPending(limit: number): Promise<number>;
}

