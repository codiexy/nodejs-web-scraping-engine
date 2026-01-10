import type { Address } from '../entities/Address.js';

/**
 * Repository interface for Address cache operations
 */
export interface IAddressRepository {
  /**
   * Find address by coordinates (for reverse geocoding cache)
   */
  findByCoordinates(
    latitude: number,
    longitude: number,
    tolerance?: number
  ): Promise<Address | null>;

  /**
   * Find address by search query (for forward geocoding cache)
   */
  findBySearchQuery(searchQuery: string): Promise<Address | null>;

  /**
   * Find address by location fields (city, state, zipCode, country)
   */
  findByLocation(criteria: {
    city?: string;
    state?: string;
    zipCode?: string;
    country?: string;
    street?: string;
  }): Promise<Address | null>;

  /**
   * Create a new address cache entry
   */
  create(address: Address): Promise<Address>;

  /**
   * Update an existing address cache entry
   */
  update(id: number, address: Partial<Address>): Promise<Address>;

  /**
   * Upsert (update if exists, insert if not) address cache entry
   */
  upsert(address: Address): Promise<Address>;

  /**
   * Delete address by ID
   */
  delete(id: number): Promise<void>;
}

