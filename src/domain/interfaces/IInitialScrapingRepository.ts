import type { InitialScraping, InitialScrapingStatus } from '../entities/InitialScraping.js';

export interface IInitialScrapingRepository {
  create(data: {
    fk?: number | null;
    otherData: Record<string, unknown>;
    status?: InitialScrapingStatus;
    uniqueKey?: string | null;
    uniqueValue?: string | null;
  }): Promise<InitialScraping>;

  findByUniqueKey(uniqueKey: string, uniqueValue: string): Promise<InitialScraping | null>;

  findByStatus(status: InitialScrapingStatus, limit?: number, offset?: number): Promise<InitialScraping[]>;

  updateStatus(id: number, status: InitialScrapingStatus): Promise<InitialScraping>;

  updateFk(id: number, fk: number): Promise<InitialScraping>;

  findById(id: number): Promise<InitialScraping | null>;
}

