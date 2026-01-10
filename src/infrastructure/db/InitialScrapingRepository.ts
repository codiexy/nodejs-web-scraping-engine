import type { IInitialScrapingRepository } from '../../domain/interfaces/IInitialScrapingRepository.js';
import type { InitialScraping, InitialScrapingStatus } from '../../domain/entities/InitialScraping.js';
import { getPrismaClient } from './prisma.js';
import type { Logger } from 'pino';
import type { Prisma } from '@prisma/client';

export class InitialScrapingRepository implements IInitialScrapingRepository {
  constructor(private readonly logger: Logger) {}

  async create(data: {
    fk?: number | null;
    scraper?: string;
    otherData: Record<string, unknown>;
    status?: InitialScrapingStatus;
    uniqueKey?: string | null;
    uniqueValue?: string | null;
  }): Promise<InitialScraping> {
    const prisma = getPrismaClient(this.logger);

    const result = await prisma.initialScraping.create({
      data: {
        fk: data.fk ?? null,
        scraper: data.scraper ?? 'flatfox', // Default to flatfox for backward compatibility
        otherData: data.otherData as unknown as Prisma.InputJsonValue,
        status: data.status ?? 0,
        uniqueKey: data.uniqueKey ?? null,
        uniqueValue: data.uniqueValue ?? null,
      },
    });

    return this.mapPrismaToInitialScraping(result);
  }

  async findByUniqueKey(uniqueKey: string, uniqueValue: string, scraper?: string): Promise<InitialScraping | null> {
    const prisma = getPrismaClient(this.logger);
    const where: any = {
      uniqueKey,
      uniqueValue,
    };
    
    // Filter by scraper if provided
    if (scraper) {
      where.scraper = scraper;
    }
    
    const result = await prisma.initialScraping.findFirst({
      where,
    });

    if (!result) {
      return null;
    }

    return this.mapPrismaToInitialScraping(result);
  }

  async findByStatus(
    status: InitialScrapingStatus,
    limit = 100,
    offset = 0,
    scraper?: string
  ): Promise<InitialScraping[]> {
    const prisma = getPrismaClient(this.logger);
    const where: any = { status };
    
    // Filter by scraper if provided
    if (scraper) {
      where.scraper = scraper;
    }
    
    const results = await prisma.initialScraping.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      take: limit,
      skip: offset,
    });

    return results.map((row) => this.mapPrismaToInitialScraping(row));
  }

  async updateStatus(id: number, status: InitialScrapingStatus): Promise<InitialScraping> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.initialScraping.update({
      where: { id },
      data: {
        status,
        updatedAt: new Date(),
      },
    });

    return this.mapPrismaToInitialScraping(result);
  }

  async updateFk(id: number, fk: number): Promise<InitialScraping> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.initialScraping.update({
      where: { id },
      data: {
        fk,
        updatedAt: new Date(),
      },
    });

    return this.mapPrismaToInitialScraping(result);
  }

  async findById(id: number): Promise<InitialScraping | null> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.initialScraping.findUnique({
      where: { id },
    });

    if (!result) {
      return null;
    }

    return this.mapPrismaToInitialScraping(result);
  }

  /**
   * Bulk update error status (2) to pending (0)
   * @param limit - Maximum number of entries to update
   * @returns Number of entries updated
   */
  async bulkUpdateErrorToPending(limit: number): Promise<number> {
    const prisma = getPrismaClient(this.logger);
    
    // Find all error entries (status = 2) up to the limit
    const errorEntries = await prisma.initialScraping.findMany({
      where: { status: 2 },
      orderBy: { updatedAt: 'asc' }, // Update oldest errors first
      take: limit,
      select: { id: true },
    });

    if (errorEntries.length === 0) {
      return 0;
    }

    // Bulk update all found entries to pending (status = 0)
    const result = await prisma.initialScraping.updateMany({
      where: {
        id: {
          in: errorEntries.map(e => e.id),
        },
        status: 2, // Double-check status hasn't changed
      },
      data: {
        status: 0, // Set to pending
        updatedAt: new Date(),
      },
    });

    return result.count;
  }

  private mapPrismaToInitialScraping(row: any): InitialScraping {
    return {
      id: row.id,
      fk: row.fk ? Number(row.fk) : null,
      scraper: row.scraper || 'flatfox', // Default to flatfox for backward compatibility
      otherData: row.otherData ? (row.otherData as Record<string, unknown>) : {},
      status: row.status as InitialScrapingStatus,
      uniqueKey: row.uniqueKey || null,
      uniqueValue: row.uniqueValue || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

