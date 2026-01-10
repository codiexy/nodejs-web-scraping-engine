import type { IAddressRepository } from '../../domain/interfaces/IAddressRepository.js';
import type { Address } from '../../domain/entities/Address.js';
import { getPrismaClient } from './prisma.js';
import type { Logger } from 'pino';
import type { Prisma } from '@prisma/client';

export class AddressRepository implements IAddressRepository {
  constructor(private readonly logger: Logger) {}

  /**
   * Find address by coordinates with optional tolerance
   * Uses a small tolerance (0.0001 degrees ≈ 11 meters) for coordinate matching
   */
  async findByCoordinates(
    latitude: number,
    longitude: number,
    tolerance: number = 0.0001
  ): Promise<Address | null> {
    const prisma = getPrismaClient(this.logger);

    try {
      const latMin = Number(latitude) - tolerance;
      const latMax = Number(latitude) + tolerance;
      const lngMin = Number(longitude) - tolerance;
      const lngMax = Number(longitude) + tolerance;

      const result = await prisma.address.findFirst({
        where: {
          latitude: {
            gte: latMin,
            lte: latMax,
          },
          longitude: {
            gte: lngMin,
            lte: lngMax,
          },
        },
        orderBy: { updatedAt: 'desc' },
      });

      if (!result) {
        return null;
      }

      return this.mapPrismaToAddress(result);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to find address by coordinates'
      );
      return null;
    }
  }

  /**
   * Find address by search query (normalized)
   */
  async findBySearchQuery(searchQuery: string): Promise<Address | null> {
    const prisma = getPrismaClient(this.logger);

    try {
      // Normalize search query (lowercase, trim)
      const normalizedQuery = searchQuery.toLowerCase().trim();

      const result = await prisma.address.findFirst({
        where: {
          searchQuery: normalizedQuery,
        },
        orderBy: { updatedAt: 'desc' },
      });

      if (!result) {
        return null;
      }

      return this.mapPrismaToAddress(result);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to find address by search query'
      );
      return null;
    }
  }

  /**
   * Find address by location fields (partial matching)
   */
  async findByLocation(criteria: {
    city?: string;
    state?: string;
    zipCode?: string;
    country?: string;
    street?: string;
  }): Promise<Address | null> {
    const prisma = getPrismaClient(this.logger);

    try {
      const where: Prisma.AddressWhereInput = {};

      if (criteria.street) {
        where.street = { contains: criteria.street, mode: 'insensitive' };
      }
      if (criteria.city) {
        where.city = { contains: criteria.city, mode: 'insensitive' };
      }
      if (criteria.state) {
        where.state = { contains: criteria.state, mode: 'insensitive' };
      }
      if (criteria.zipCode) {
        where.zipCode = criteria.zipCode;
      }
      if (criteria.country) {
        where.country = { contains: criteria.country, mode: 'insensitive' };
      }

      const result = await prisma.address.findFirst({
        where,
        orderBy: { updatedAt: 'desc' },
      });

      if (!result) {
        return null;
      }

      return this.mapPrismaToAddress(result);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to find address by location'
      );
      return null;
    }
  }

  /**
   * Create a new address cache entry
   */
  async create(address: Address): Promise<Address> {
    const prisma = getPrismaClient(this.logger);

    try {
      const data: Prisma.AddressCreateInput = {
        street: address.street || null,
        city: address.city || null,
        state: address.state || null,
        zipCode: address.zipCode || null,
        country: address.country || null,
        countryCode: address.countryCode || null,
        latitude: address.latitude ? Number(address.latitude) : null,
        longitude: address.longitude ? Number(address.longitude) : null,
        fullAddress: address.fullAddress || null,
        addressData: address.addressData
          ? (address.addressData as Prisma.InputJsonValue)
          : undefined,
        searchQuery: address.searchQuery
          ? address.searchQuery.toLowerCase().trim()
          : null,
      };

      const result = await prisma.address.create({ data });

      return this.mapPrismaToAddress(result);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to create address cache entry'
      );
      throw error;
    }
  }

  /**
   * Update an existing address cache entry
   */
  async update(id: number, address: Partial<Address>): Promise<Address> {
    const prisma = getPrismaClient(this.logger);

    try {
      const updateData: Prisma.AddressUpdateInput = {
        updatedAt: new Date(),
      };

      if (address.street !== undefined) updateData.street = address.street || null;
      if (address.city !== undefined) updateData.city = address.city || null;
      if (address.state !== undefined) updateData.state = address.state || null;
      if (address.zipCode !== undefined) updateData.zipCode = address.zipCode || null;
      if (address.country !== undefined) updateData.country = address.country || null;
      if (address.countryCode !== undefined)
        updateData.countryCode = address.countryCode || null;
      if (address.latitude !== undefined)
        updateData.latitude = address.latitude ? Number(address.latitude) : null;
      if (address.longitude !== undefined)
        updateData.longitude = address.longitude ? Number(address.longitude) : null;
      if (address.fullAddress !== undefined)
        updateData.fullAddress = address.fullAddress || null;
      if (address.addressData !== undefined)
        updateData.addressData = address.addressData
          ? (address.addressData as Prisma.InputJsonValue)
          : undefined;
      if (address.searchQuery !== undefined)
        updateData.searchQuery = address.searchQuery
          ? address.searchQuery.toLowerCase().trim()
          : null;

      const result = await prisma.address.update({
        where: { id },
        data: updateData,
      });

      return this.mapPrismaToAddress(result);
    } catch (error) {
      this.logger.error(
        { id, error: error instanceof Error ? error.message : String(error) },
        'Failed to update address cache entry'
      );
      throw error;
    }
  }

  /**
   * Upsert address cache entry
   * For reverse geocoding: Uses coordinates to find existing entry
   * For forward geocoding: Uses searchQuery to find existing entry
   */
  async upsert(address: Address): Promise<Address> {
    const prisma = getPrismaClient(this.logger);

    try {
      // Determine how to find existing entry
      let whereClause: Prisma.AddressWhereInput | null = null;

      // Priority 1: Match by coordinates if both are provided
      if (address.latitude !== undefined && address.longitude !== undefined) {
        const tolerance = 0.0001;
        const lat = Number(address.latitude);
        const lng = Number(address.longitude);

        whereClause = {
          latitude: { gte: lat - tolerance, lte: lat + tolerance },
          longitude: { gte: lng - tolerance, lte: lng + tolerance },
        };
      }
      // Priority 2: Match by searchQuery
      else if (address.searchQuery) {
        whereClause = {
          searchQuery: address.searchQuery.toLowerCase().trim(),
        };
      }

      // Prepare data
      const data: Prisma.AddressCreateInput = {
        street: address.street || null,
        city: address.city || null,
        state: address.state || null,
        zipCode: address.zipCode || null,
        country: address.country || null,
        countryCode: address.countryCode || null,
        latitude: address.latitude ? Number(address.latitude) : null,
        longitude: address.longitude ? Number(address.longitude) : null,
        fullAddress: address.fullAddress || null,
        addressData: address.addressData
          ? (address.addressData as Prisma.InputJsonValue)
          : undefined,
        searchQuery: address.searchQuery
          ? address.searchQuery.toLowerCase().trim()
          : null,
      };

      let result;

      if (whereClause) {
        // Try to find existing entry
        const existing = await prisma.address.findFirst({
          where: whereClause,
        });

        if (existing) {
          // Update existing entry
          result = await prisma.address.update({
            where: { id: existing.id },
            data: {
              ...data,
              updatedAt: new Date(),
            },
          });
        } else {
          // Create new entry
          result = await prisma.address.create({ data });
        }
      } else {
        // No matching criteria, just create new entry
        result = await prisma.address.create({ data });
      }

      return this.mapPrismaToAddress(result);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to upsert address cache entry'
      );
      throw error;
    }
  }

  /**
   * Delete address by ID
   */
  async delete(id: number): Promise<void> {
    const prisma = getPrismaClient(this.logger);

    try {
      await prisma.address.delete({
        where: { id },
      });
    } catch (error) {
      this.logger.error(
        { id, error: error instanceof Error ? error.message : String(error) },
        'Failed to delete address cache entry'
      );
      throw error;
    }
  }

  /**
   * Map Prisma model to Address entity
   */
  private mapPrismaToAddress(prismaAddress: any): Address {
    return {
      id: prismaAddress.id,
      street: prismaAddress.street || undefined,
      city: prismaAddress.city || undefined,
      state: prismaAddress.state || undefined,
      zipCode: prismaAddress.zipCode || undefined,
      country: prismaAddress.country || undefined,
      countryCode: prismaAddress.countryCode || undefined,
      latitude: prismaAddress.latitude ? Number(prismaAddress.latitude) : undefined,
      longitude: prismaAddress.longitude ? Number(prismaAddress.longitude) : undefined,
      fullAddress: prismaAddress.fullAddress || undefined,
      addressData: prismaAddress.addressData as Record<string, unknown> | undefined,
      searchQuery: prismaAddress.searchQuery || undefined,
      createdAt: prismaAddress.createdAt,
      updatedAt: prismaAddress.updatedAt,
    };
  }
}

