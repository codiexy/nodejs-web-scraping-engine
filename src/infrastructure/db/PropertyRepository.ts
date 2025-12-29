import type { IPropertyRepository } from '../../domain/interfaces/IPropertyRepository.js';
import type { Property } from '../../domain/entities/Property.js';
import { getPrismaClient } from './prisma.js';
import type { Logger } from 'pino';
import type { Prisma } from '@prisma/client';

export class PropertyRepository implements IPropertyRepository {
  constructor(private readonly logger: Logger) {}

  async create(property: Property): Promise<Property> {
    const prisma = getPrismaClient(this.logger);

    const data = {
      title: property.title,
      description: property.description || null,
      price: property.price || null,
      otherData: property.otherData as unknown as Prisma.InputJsonValue,
      status: property.status || null,
    } as any; // Type assertion needed until Prisma client is regenerated

    const result = await prisma.property.create({
      data,
    });

    return this.mapPrismaToProperty(result);
  }

  async update(id: number, property: Partial<Property>): Promise<Property> {
    const prisma = getPrismaClient(this.logger);

    const updateData: any = {
      updatedAt: new Date(),
    };

    if (property.title !== undefined) {
      updateData.title = property.title;
    }
    if (property.description !== undefined) {
      updateData.description = property.description || null;
    }
    if (property.price !== undefined) {
      updateData.price = property.price || null;
    }
    if (property.otherData !== undefined) {
      updateData.otherData = property.otherData as unknown as Prisma.InputJsonValue;
    }
    if (property.status !== undefined) {
      updateData.status = property.status || null;
    }

    const result = await prisma.property.update({
      where: { id },
      data: updateData as any, // Type assertion needed until Prisma client is regenerated
    });

    return this.mapPrismaToProperty(result);
  }

  async findById(id: number): Promise<Property | null> {
    const prisma = getPrismaClient(this.logger);
    const result = await prisma.property.findUnique({
      where: { id },
    });

    if (!result) {
      return null;
    }

    return this.mapPrismaToProperty(result);
  }

  async findByPropertyDetailsUrl(url: string): Promise<Property | null> {
    const prisma = getPrismaClient(this.logger);
    
    // Search in otherData JSON for propertyDetailsUrl
    // Note: This uses a raw query since Prisma's JSON filtering can be limited
    // In production, you might want to use a more sophisticated approach
    const results = await prisma.$queryRaw<Array<{
      id: number;
      title: string;
      description: string | null;
      other_data: unknown;
      status: string | null;
      created_at: Date;
      updated_at: Date;
    }>>`
      SELECT * FROM properties
      WHERE other_data::text LIKE ${`%"propertyDetailsUrl":"${url}"%`}
      LIMIT 1
    `;

    if (results.length === 0) {
      return null;
    }

    const row = results[0];
    return this.mapPrismaToProperty({
      id: row.id,
      title: row.title,
      description: row.description,
      otherData: row.other_data,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  async findAll(limit = 100, offset = 0): Promise<Property[]> {
    const prisma = getPrismaClient(this.logger);
    const results = await prisma.property.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });

    return results.map((row) => this.mapPrismaToProperty(row));
  }

  async deleteOlderThan(days: number): Promise<number> {
    const prisma = getPrismaClient(this.logger);
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    const result = await prisma.property.deleteMany({
      where: {
        createdAt: {
          lt: cutoffDate,
        },
      },
    });

    return result.count;
  }

  private mapPrismaToProperty(row: any): Property {
    // Handle both old and new column names for backward compatibility
    const otherData = row.otherData ?? row.priceData;
    
    return {
      id: row.id,
      title: row.title,
      description: row.description || undefined,
      price: row.price ? parseFloat(row.price.toString()) : undefined,
      otherData: otherData ? (otherData as Record<string, unknown>) : {},
      status: row.status || undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
