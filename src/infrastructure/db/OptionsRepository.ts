import type { IOptionsRepository } from '../../domain/interfaces/IOptionsRepository.js';
import type { Option } from '../../domain/entities/Option.js';
import { getPrismaClient } from './prisma.js';
import type { Logger } from 'pino';

export class OptionsRepository implements IOptionsRepository {
  constructor(private readonly logger: Logger) {}

  async upsert(key: string, value: string, status?: string | null): Promise<Option> {
    try {
      const prisma = getPrismaClient(this.logger);

      if (!prisma || !prisma.option) {
        throw new Error('Prisma client or option model is not available');
      }

      const result = await prisma.option.upsert({
        where: { key },
        update: {
          value,
          status: status ?? null,
          updatedAt: new Date(),
        },
        create: {
          key,
          value,
          status: status ?? null,
        },
      });

      return this.mapPrismaToOption(result);
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
          errorStack: error instanceof Error ? error.stack : undefined,
          key,
          value,
          status,
        },
        'Failed to upsert option'
      );
      throw error;
    }
  }

  async findByKey(key: string): Promise<Option | null> {
    try {
      const prisma = getPrismaClient(this.logger);

      if (!prisma || !prisma.option) {
        throw new Error('Prisma client or option model is not available');
      }

      const result = await prisma.option.findUnique({
        where: { key },
      });

      if (!result) {
        return null;
      }

      return this.mapPrismaToOption(result);
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
          errorStack: error instanceof Error ? error.stack : undefined,
          key,
        },
        'Failed to find option by key'
      );
      throw error;
    }
  }

  async updateValue(key: string, value: string): Promise<Option> {
    const prisma = getPrismaClient(this.logger);

    const result = await prisma.option.update({
      where: { key },
      data: {
        value,
        updatedAt: new Date(),
      },
    });

    return this.mapPrismaToOption(result);
  }

  async delete(key: string): Promise<void> {
    const prisma = getPrismaClient(this.logger);

    await prisma.option.delete({
      where: { key },
    });
  }

  async findByStatus(status: string): Promise<Option[]> {
    const prisma = getPrismaClient(this.logger);

    const results = await prisma.option.findMany({
      where: { status },
    });

    return results.map((result) => this.mapPrismaToOption(result as {
      id: number;
      key: string;
      value: string;
      status: string | null;
      createdAt: Date;
      updatedAt: Date;
    }));
  }

  private mapPrismaToOption(prismaOption: {
    id: number;
    key: string;
    value: string;
    status: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): Option {
    return {
      id: prismaOption.id,
      key: prismaOption.key,
      value: prismaOption.value,
      status: prismaOption.status,
      createdAt: prismaOption.createdAt,
      updatedAt: prismaOption.updatedAt,
    };
  }
}

