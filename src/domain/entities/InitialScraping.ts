export type InitialScrapingStatus = 0 | 1 | 2; // 0 = Pending, 1 = Done, 2 = Error

export interface InitialScraping {
  id: number;
  fk: number | null; // Flatfox pk
  scraper: string; // Scraper identifier (flatfox, alloggiticino, etc.)
  otherData: Record<string, unknown>; // Raw API metadata
  status: InitialScrapingStatus;
  uniqueKey: string | null;
  uniqueValue: string | null;
  createdAt: Date;
  updatedAt: Date;
}

