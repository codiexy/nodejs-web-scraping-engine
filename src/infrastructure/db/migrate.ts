import pino from 'pino';
import { getPrismaClient, closePrismaClient } from './prisma.js';

const logger = pino({ level: 'info' });

async function migrate() {
  const prisma = getPrismaClient(logger);

  try {
    logger.info('Running Prisma migrations...');

    // Prisma migrations are handled via CLI: npx prisma migrate dev
    // This script can be used to verify the database connection
    await prisma.$connect();
    logger.info('Database connection verified');

    // You can also run migrations programmatically if needed:
    // await prisma.$executeRawUnsafe('...');
    
    logger.info('Database setup completed successfully');
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Migration failed'
    );
    process.exit(1);
  } finally {
    await closePrismaClient();
  }
}

migrate();
