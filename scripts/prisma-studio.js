#!/usr/bin/env node
// Script to run Prisma Studio with DATABASE_URL
import { config } from 'dotenv';
import { execSync } from 'child_process';

// Load .env file
config();

// Get DATABASE_URL from env (required)
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error('Error: DATABASE_URL is required in .env file');
  console.error('Please set DATABASE_URL in your .env file');
  console.error('Format: postgresql://USER:PASSWORD@HOST:PORT/DATABASE?schema=SCHEMA');
  process.exit(1);
}

// Set DATABASE_URL in environment
process.env.DATABASE_URL = databaseUrl;

// Run Prisma Studio
execSync('npx prisma studio', { stdio: 'inherit', env: process.env });
