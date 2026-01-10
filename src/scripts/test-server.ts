#!/usr/bin/env node
/**
 * HTTP test server for Flatfox scraper
 * Provides REST API endpoints for testing
 * 
 * Usage:
 *   npm run test:server
 * 
 * Endpoints:
 *   GET  /health                    - Health check
 *   POST /test/listing               - Test single listing
 *   POST /test/listings              - Test multiple listings
 *   GET  /test/results               - Get last test results
 */

import express from 'express';
import { FlatfoxScraper } from '../infrastructure/scrapers/FlatfoxScraper.js';
import { FetchListingAPI } from '../application/usecases/FetchListingAPI.js';
import { PropertyRepository } from '../infrastructure/db/PropertyRepository.js';
import { QueueRepository } from '../infrastructure/db/QueueRepository.js';
import { logger } from '../utils/logger.js';
import { closePrismaClient } from '../infrastructure/db/prisma.js';
import { IScraper } from '../domain/interfaces/IScraper.js';

const app = express();
app.use(express.json());

const PORT = process.env.TEST_SERVER_PORT || 3001;

interface TestRequest {
  ids?: string | number[];
  save?: boolean;
}

let lastResults: any = null;

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Test single listing
app.post('/test/listing', async (req, res) => {
  const { save = false }: TestRequest = req.body;

  try {
    const scraper = new FlatfoxScraper(logger);
    const result = await scraper.scrapeListingsPage();
    const properties = result.properties;

    if (properties.length === 0) {
      return res.status(404).json({ error: 'Property not found' });
    }

    const property = properties[0];
    let savedProperty = null;

    if (save) {
      const propertyRepo = new PropertyRepository(logger);
      const queueRepo = new QueueRepository(logger);
      const fetchListingAPI = new FetchListingAPI([scraper as unknown as IScraper], propertyRepo, queueRepo, logger);
      
      const saveResult = await fetchListingAPI.execute();
      if (saveResult.propertiesCreated > 0) {
        // Get the saved property
        const saved = await propertyRepo.findAll(1, 0);
        savedProperty = saved[0] || null;
      }
    }

    const response = {
      success: true,
      property: {
        ...property,
        id: savedProperty?.id || null,
      },
      saved: save && savedProperty !== null,
    };

    lastResults = response;
    return res.json(response);
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Test listing failed'
    );
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// Test multiple listings
app.post('/test/listings', async (req, res) => {
  const { save = false }: TestRequest = req.body;

  try {
    const scraper = new FlatfoxScraper(logger);

    const result = await scraper.scrapeListingsPage();
    const properties = result.properties;

    let savedCount = 0;
    const savedProperties: any[] = [];

    if (save && properties.length > 0) {
      const propertyRepo = new PropertyRepository(logger);
      const queueRepo = new QueueRepository(logger);
      const fetchListingAPI = new FetchListingAPI([scraper as unknown as IScraper], propertyRepo, queueRepo, logger);
      
      try {
        const saveResult = await fetchListingAPI.execute();
        savedCount = saveResult.propertiesCreated;
        
        // Get saved properties
        const saved = await propertyRepo.findAll(properties.length, 0);
        savedProperties.push(...saved);
      } catch (error) {
        logger.warn(
          { error: error instanceof Error ? error.message : String(error) },
          'Failed to save properties'
        );
      }
    }

    const response = {
      success: true,
      count: properties.length,
      properties: properties.map((prop, index) => ({
        ...prop,
        id: savedProperties[index]?.id || null,
      })),
      saved: save,
      savedCount,
    };

    lastResults = response;
    return res.json(response);
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Test listings failed'
    );
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// Get last test results
app.get('/test/results', (_req, res) => {
  if (!lastResults) {
    return res.status(404).json({ error: 'No test results available' });
  }
  return res.json(lastResults);
});

// Start server
const server = app.listen(PORT, () => {
  logger.info(`Test server running on http://localhost:${PORT}`);
  console.log('\n🚀 Flatfox Test Server Started!');
  console.log(`\nAvailable endpoints:`);
  console.log(`  GET  http://localhost:${PORT}/health`);
  console.log(`  POST http://localhost:${PORT}/test/listing`);
  console.log(`  POST http://localhost:${PORT}/test/listings`);
  console.log(`  GET  http://localhost:${PORT}/test/results`);
  console.log(`\nExample requests:`);
  console.log(`  curl -X POST http://localhost:${PORT}/test/listing \\`);
  console.log(`    -H "Content-Type: application/json" \\`);
  console.log(`    -d '{"url": "https://flatfox.ch/en/flat/.../85632734/"}'`);
  console.log(`\n  curl -X POST http://localhost:${PORT}/test/listings \\`);
  console.log(`    -H "Content-Type: application/json" \\`);
  console.log(`    -d '{"ids": "85632922,85632921"}'`);
  console.log('\n');
});

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down test server...');
  server.close(async () => {
    await closePrismaClient();
    process.exit(0);
  });
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down test server...');
  server.close(async () => {
    await closePrismaClient();
    process.exit(0);
  });
});

