import type { Option } from '../entities/Option.js';

export interface IOptionsRepository {
  /**
   * Create or update an option (upsert by key)
   */
  upsert(key: string, value: string, status?: string | null): Promise<Option>;

  /**
   * Find option by key
   */
  findByKey(key: string): Promise<Option | null>;

  /**
   * Update option value by key
   */
  updateValue(key: string, value: string): Promise<Option>;

  /**
   * Delete option by key
   */
  delete(key: string): Promise<void>;

  /**
   * Find all options with a specific status
   */
  findByStatus(status: string): Promise<Option[]>;
}

