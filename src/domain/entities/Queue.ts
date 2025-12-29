export type QueueStatus = 'draft' | 'pending' | 'done' | 'error';

export interface Queue {
  id: number;
  propertyId: number;
  error?: Record<string, unknown> | null;
  status: QueueStatus;
  createdAt: Date;
  updatedAt: Date;
}

