import type { Queue, QueueStatus } from '../entities/Queue.js';

export interface IQueueRepository {
  /**
   * Create a new queue entry for a property
   */
  create(propertyId: number, status?: QueueStatus): Promise<Queue>;

  /**
   * Find queue entry by property ID
   */
  findByPropertyId(propertyId: number): Promise<Queue | null>;

  /**
   * Find queue entry by ID
   */
  findById(id: number): Promise<Queue | null>;

  /**
   * Update queue status by queue ID
   */
  updateStatus(id: number, status: QueueStatus, error?: Record<string, unknown> | null): Promise<Queue>;

  /**
   * Update queue status by property ID
   */
  updateStatusByPropertyId(propertyId: number, status: QueueStatus, error?: Record<string, unknown> | null): Promise<Queue>;

  /**
   * Find all queue entries with a specific status
   */
  findByStatus(status: QueueStatus, limit?: number, offset?: number): Promise<Queue[]>;

  /**
   * Delete queue entry
   */
  delete(id: number): Promise<void>;

  /**
   * Bulk update error status to pending
   * @param limit - Maximum number of entries to update
   * @returns Number of entries updated
   */
  bulkUpdateErrorToPending(limit: number): Promise<number>;
}

