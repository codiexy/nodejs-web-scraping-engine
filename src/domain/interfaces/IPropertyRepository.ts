import type { Property } from '../entities/Property.js';

export interface IPropertyRepository {
  /**
   * Create a new property with basic data
   */
  create(property: Property): Promise<Property>;

  /**
   * Update an existing property with complete data
   */
  update(id: number, property: Partial<Property>): Promise<Property>;

  /**
   * Find property by ID
   */
  findById(id: number): Promise<Property | null>;

  /**
   * Find property by property details URL (extracted from otherData)
   */
  findByPropertyDetailsUrl(url: string): Promise<Property | null>;

  /**
   * Get all properties
   */
  findAll(limit?: number, offset?: number): Promise<Property[]>;

  /**
   * Delete old properties (cleanup)
   */
  deleteOlderThan(days: number): Promise<number>;
}


