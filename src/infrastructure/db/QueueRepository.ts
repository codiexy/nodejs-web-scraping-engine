import type { IQueueRepository } from '../../domain/interfaces/IQueueRepository.js';
import type { Queue, QueueStatus } from '../../domain/entities/Queue.js';
import { getPrismaClient } from './prisma.js';
import type { Logger } from 'pino';
import { Prisma } from '@prisma/client';

export class QueueRepository implements IQueueRepository {
  constructor(private readonly logger: Logger) {}

  async create(propertyId: number, status: QueueStatus = 'draft'): Promise<Queue> {
    const prisma = getPrismaClient(this.logger);

    const result = await prisma.queue.create({
      data: {
        propertyId,
        status,
      },
    });

    return this.mapPrismaToQueue(result);
  }

  async findByPropertyId(propertyId: number): Promise<Queue | null> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.queue.findFirst({
      where: { propertyId },
      orderBy: { createdAt: 'desc' },
    });

    if (!result) {
      return null;
    }

    return this.mapPrismaToQueue(result);
  }

  async findById(id: number): Promise<Queue | null> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.queue.findUnique({
      where: { id },
    });

    if (!result) {
      return null;
    }

    return this.mapPrismaToQueue(result);
  }

  async updateStatus(
    id: number,
    status: QueueStatus,
    error?: Record<string, unknown> | null
  ): Promise<Queue> {
    const prisma = getPrismaClient(this.logger);

    const updateData: Prisma.QueueUpdateInput = {
      status,
      updatedAt: new Date(),
    };

    if (error !== undefined) {
      updateData.error = error as unknown as Prisma.InputJsonValue;
    }

    const result = await prisma.queue.update({
      where: { id },
      data: updateData,
    });

    return this.mapPrismaToQueue(result);
  }

  async updateStatusByPropertyId(
    propertyId: number,
    status: QueueStatus,
    error?: Record<string, unknown> | null
  ): Promise<Queue> {
    const prisma = getPrismaClient(this.logger);

    // Find the queue entry by property ID
    const queue = await prisma.queue.findFirst({
      where: { propertyId },
      orderBy: { createdAt: 'desc' },
    });

    if (!queue) {
      throw new Error(`Queue entry not found for property ID: ${propertyId}`);
    }

    const updateData: Prisma.QueueUpdateInput = {
      status,
      updatedAt: new Date(),
    };

    if (error !== undefined) {
      updateData.error = error as unknown as Prisma.InputJsonValue;
    }

    const result = await prisma.queue.update({
      where: { id: queue.id },
      data: updateData,
    });

    return this.mapPrismaToQueue(result);
  }

  async findByStatus(
    status: QueueStatus,
    limit = 100,
    offset = 0
  ): Promise<Queue[]> {
    const prisma = getPrismaClient(this.logger);
    const results = await prisma.queue.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: limit,
      skip: offset,
      include: {
        property: true,
      },
    });

    return results.map((row) => this.mapPrismaToQueue(row));
  }

  async delete(id: number): Promise<void> {
    const prisma = getPrismaClient(this.logger);
    await prisma.queue.delete({
      where: { id },
    });
  }

  /**
   * Bulk update error status to pending
   * @param limit - Maximum number of entries to update
   * @returns Number of entries updated
   */
  async bulkUpdateErrorToPending(limit: number): Promise<number> {
    const prisma = getPrismaClient(this.logger);
    
    // Find all error entries up to the limit
    const errorEntries = await prisma.queue.findMany({
      where: { status: 'error' },
      orderBy: { updatedAt: 'asc' }, // Update oldest errors first
      take: limit,
      select: { id: true },
    });

    if (errorEntries.length === 0) {
      return 0;
    }

    // Bulk update all found entries
    const result = await prisma.queue.updateMany({
      where: {
        id: {
          in: errorEntries.map(e => e.id),
        },
        status: 'error', // Double-check status hasn't changed
      },
      data: {
        status: 'pending',
        error: Prisma.JsonNull, // Clear error data
        updatedAt: new Date(),
      },
    });

    return result.count;
  }

  private mapPrismaToQueue(row: any): Queue {
    return {
      id: row.id,
      propertyId: row.propertyId,
      error: row.error ? (row.error as Record<string, unknown>) : null,
      status: row.status as QueueStatus,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

