import type { IInitialScrapingRepository } from '../../domain/interfaces/IInitialScrapingRepository.js';
import type { InitialScraping, InitialScrapingStatus } from '../../domain/entities/InitialScraping.js';
import { getPrismaClient } from './prisma.js';
import type { Logger } from 'pino';
import type { Prisma } from '@prisma/client';

export class InitialScrapingRepository implements IInitialScrapingRepository {
  constructor(private readonly logger: Logger) {}

  async create(data: {
    fk?: number | null;
    otherData: Record<string, unknown>;
    status?: InitialScrapingStatus;
    uniqueKey?: string | null;
    uniqueValue?: string | null;
  }): Promise<InitialScraping> {
    const prisma = getPrismaClient(this.logger);

    const result = await prisma.initialScraping.create({
      data: {
        fk: data.fk ?? null,
        otherData: data.otherData as unknown as Prisma.InputJsonValue,
        status: data.status ?? 0,
        uniqueKey: data.uniqueKey ?? null,
        uniqueValue: data.uniqueValue ?? null,
      },
    });

    return this.mapPrismaToInitialScraping(result);
  }

  async findByUniqueKey(uniqueKey: string, uniqueValue: string): Promise<InitialScraping | null> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.initialScraping.findFirst({
      where: {
        uniqueKey,
        uniqueValue,
      },
    });

    if (!result) {
      return null;
    }

    return this.mapPrismaToInitialScraping(result);
  }

  async findByStatus(
    status: InitialScrapingStatus,
    limit = 100,
    offset = 0
  ): Promise<InitialScraping[]> {
    const prisma = getPrismaClient(this.logger);
    const results = await prisma.initialScraping.findMany({
      where: { status },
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

  private mapPrismaToInitialScraping(row: any): InitialScraping {
    return {
      id: row.id,
      fk: row.fk ? Number(row.fk) : null,
      otherData: row.otherData ? (row.otherData as Record<string, unknown>) : {},
      status: row.status as InitialScrapingStatus,
      uniqueKey: row.uniqueKey || null,
      uniqueValue: row.uniqueValue || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

