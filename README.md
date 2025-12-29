# 🏠 Real Estate Web Scraper

<div align="center">

![Node.js](https://img.shields.io/badge/Node.js-22.0.0+-green?style=for-the-badge&logo=node.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6+-blue?style=for-the-badge&logo=typescript)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-12+-blue?style=for-the-badge&logo=postgresql)
![License](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)
![TypeScript](https://img.shields.io/badge/TypeScript-Ready-blue?style=for-the-badge&logo=typescript)

**A production-ready Node.js web scraping application for collecting and processing real estate listings from multiple sources with automated cron jobs, queue-based processing, and bulk API integration.**

[Features](#-features) • [Installation](#-installation--setup) • [Usage](#-usage) • [Documentation](#-documentation) • [Contributing](#-contributing)

</div>

---

## 📋 Table of Contents

- [Overview](#-overview)
- [Features](#-features)
- [Requirements](#-requirements)
- [Installation & Setup](#-installation--setup)
- [Configuration](#-configuration)
- [Usage](#-usage)
- [CLI Commands](#-cli-commands)
- [Cron Jobs](#-cron-jobs)
- [Production Deployment](#-production-deployment)
- [Architecture](#-architecture)
- [Troubleshooting](#-troubleshooting)
- [Contributing](#-contributing)
- [License](#-license)

## 🎯 Overview

**Real Estate Web Scraper** is a robust, production-ready Node.js application designed to scrape, process, and manage real estate listings from multiple sources. Built with TypeScript, Clean Architecture principles, and a queue-based processing system, it provides a scalable solution for collecting property data.

### Key Highlights

- ✅ **Multi-Source Scraping**: Supports Flatfox and Alloggiticino scrapers
- ✅ **Queue-Based Processing**: Reliable job processing with status tracking
- ✅ **Automated Cron Jobs**: 5 separate cron jobs for complete automation
- ✅ **Bulk API Integration**: Efficient bulk import to external APIs
- ✅ **Date Filtering**: Only scrapes properties from the last 3 months
- ✅ **Two-Phase Scraping**: Advanced Flatfox scraping with pre-scraping mode
- ✅ **Production Ready**: Built for reliability, scalability, and maintainability
- 🔄 **Future: Multi-Database Support** - MongoDB, MySQL, and more (coming soon)
- 🔄 **Future: More Website Scrapers** - Dynamic configuration for any real estate site

## ✨ Features

### Core Features

- **🌐 Multi-Scraper Support**
  - Flatfox scraper (API-based with two-phase mode)
  - Alloggiticino scraper (HTML-based)
  - Automatic scraper detection and configuration

- **📊 Queue Management**
  - Draft → Pending → Done/Error workflow
  - Automatic retry mechanism
  - Status tracking and monitoring

- **⏰ Automated Cron Jobs**
  - Pre-scraping (Flatfox Phase 1)
  - Scrap Properties (handles both scrapers)
  - Scrap Property Details
  - Upload Scrap Properties
  - Configurable schedules and batch sizes

- **🔄 Bulk Processing**
  - Efficient bulk import to external APIs
  - Batch processing with configurable sizes
  - Error handling and retry logic

- **📅 Smart Date Filtering**
  - Only processes properties from the last 3 months
  - Prevents duplicate processing
  - Automatic date extraction and validation

- **🏗️ Clean Architecture**
  - Domain-driven design
  - Separation of concerns
  - Testable and maintainable codebase

- **📝 Comprehensive CLI**
  - Laravel-style command interface
  - Queue management commands
  - Property inspection tools
  - Pagination controls

## 📦 Requirements

### System Requirements

- **Node.js**: Version 22.0.0 or higher
- **PostgreSQL**: Version 12 or higher
- **npm**: Version 8 or higher

### Software Dependencies

- PostgreSQL database server
- Node.js runtime environment
- Network access to target scraping websites
- Network access to external API (for bulk import)

## 🚀 Installation & Setup

### Step 1: Clone the Repository

```bash
git clone <repository-url>
cd webscraping
```

### Step 2: Install Dependencies

```bash
npm install
npx playwright install chromium
```

### Step 3: Set Up Database

```bash
# Create PostgreSQL database
createdb -U postgres real_estate_scraper

# Or using psql
psql -U postgres
CREATE DATABASE real_estate_scraper;
\q
```

### Step 4: Configure Environment

```bash
cp env.example .env
# Edit .env with your database credentials and API URLs
```

**Required Environment Variables:**
```env
# Database
DATABASE_URL="postgresql://postgres:password@localhost:5432/real_estate_scraper?schema=public"

# Scrapers (enable at least one)
ENABLE_FLATFOX=true
ENABLE_ALLOGGITICINO=true

# External API
EXTERNAL_API_URL=http://localhost:4000/api/admin/apartments/bulk-import
EXTERNAL_API_KEY=your-api-key-here

# Flatfox API (if using Flatfox)
LISTING_API_URL=https://flatfox.ch/api/v1/public-listing/
```

### Step 5: Generate Prisma Client

```bash
npm run db:generate
```

### Step 6: Run Database Migrations

```bash
npm run migrate
```

### Step 7: Build the Application

```bash
npm run build
```

### Step 8: Verify Installation

```bash
npm run cli help
```

## ⚙️ Configuration

### Environment Variables

All configuration is done through environment variables. See `env.example` for a complete list.

#### Required Variables

- `DATABASE_URL` or database connection parameters
- `EXTERNAL_API_URL` - External API endpoint for bulk import
- At least one scraper must be enabled: `ENABLE_FLATFOX=true` or `ENABLE_ALLOGGITICINO=true`

#### Optional Variables

- `EXTERNAL_API_KEY` - API key for external API authentication
- `CRON_*_SCHEDULE` - Custom cron schedules for each step
- `CRON_*_BATCH_SIZE` - Batch processing sizes
- `CRAWL_DELAY_MS` - Delay between requests (default: 2000ms)
- `LOG_LEVEL` - Logging level (default: info)

## 📖 Usage

### Quick Start

```bash
# 1. Scrape properties
npm run cli scrap-properties scraper=alloggiticino

# 2. Scrape property details
npm run cli scrap-property-details limit=10

# 3. Upload to external API
npm run cli upload-scrap-properties limit=50
```

## 📖 CLI Commands

### Getting Help

```bash
npm run cli help
```

### Scrap Properties

Scrape property listings from enabled scrapers (only last 3 months).

```bash
# Using scraper name
npm run cli scrap-properties scraper=alloggiticino
npm run cli scrap-properties scraper=flatfox

# Using URL (auto-detects scraper)
npm run cli scrap-properties url="https://www.alloggiticino.ch/appartamenti/"

# Without arguments (uses first enabled scraper)
npm run cli scrap-properties
```

**Options:**
- `url=` - URL to scrape
- `scraper=` - Scraper name (`flatfox` or `alloggiticino`)

### Pre-Scraping (Flatfox Two-Phase Mode)

```bash
# Step 1: Pre-scraping (Phase 1) - Fetch from Pin API
npm run cli pre-scraping

# Step 2: Main scraping (Phase 2) - Process pending entries
npm run cli scrap-properties scraper=flatfox
```

### Scrap Property Details

Scrape complete property details from HTML pages.

```bash
# Process latest draft properties (default: 5)
npm run cli scrap-property-details

# Process specific property
npm run cli scrap-property-details propertyId=42

# Process specific number of draft properties
npm run cli scrap-property-details limit=10
```

**Options:**
- `propertyId=` - Specific property ID to process
- `limit=` - Number of draft properties to process (default: 5)

### Upload Scrap Properties

Upload scraped properties to external API (bulk import).

```bash
# Upload latest pending properties (default: 5)
npm run cli upload-scrap-properties

# Upload specific property
npm run cli upload-scrap-properties propertyId=42

# Upload specific number of pending properties
npm run cli upload-scrap-properties limit=50
```

**Options:**
- `propertyId=` - Specific property ID to upload
- `limit=` - Number of pending properties to process (default: 5)

### Queue Commands

```bash
# Display queue status summary
npm run cli queue:status

# Retry a failed queue entry
npm run cli queue:retry 42
```

### Property Commands

```bash
# List properties (default: 10)
npm run cli property:list

# List 20 properties starting from offset 0
npm run cli property:list 20 0

# Show detailed information about a specific property
npm run cli property:show 42
```

### Pagination Commands

```bash
# Show current pagination settings
npm run cli pagination:show

# Set pagination limit
npm run cli pagination:set-limit 50

# Set pagination offset
npm run cli pagination:set-offset 0
```

## 📖 Cron Jobs

### All Cron Jobs (5 Separate Commands)

In production, you need to configure **5 separate cron jobs**:

```bash
# 1. Pre-scraping (Flatfox Phase 1 - optional, only if using Flatfox two-phase mode)
npm run cron:pre-scraping

# 2. Scrap Properties (handles both Flatfox and Alloggiticino)
#    - Alloggiticino: Direct scraping from HTML pages
#    - Flatfox: Direct scraping from API (standard mode) OR Phase 2
npm run cron:scrap-properties

# 3. Scrap Property Details (scrapes HTML for all scrapers)
npm run cron:scrap-property-details

# 4. Upload Scrap Properties (bulk import to external API)
npm run cron:upload-scrap-properties
```

**Important:** All 5 commands are **separate cron jobs** that must be configured individually in production:
1. **Pre-scraping** - Only needed for Flatfox two-phase mode (optional)
2. **Scrap Properties** - Handles both Flatfox and Alloggiticino scrapers
3. **Scrap Property Details** - Processes draft queue entries
4. **Upload Scrap Properties** - Sends processed data to external API

### Production Deployment with PM2

#### Complete Setup (All 5 Cron Jobs)

```bash
# Install PM2 globally
npm install -g pm2

# Start all 5 cron jobs (configure based on your needs)
# 1. Pre-scraping (optional - only if using Flatfox two-phase mode)
pm2 start dist/workers/cron-pre-scraping.js --name pre-scraping

# 2. Scrap Properties (handles both Flatfox and Alloggiticino automatically)
#    This single command handles both scrapers based on .env configuration
pm2 start dist/workers/cron-fetch-listings.js --name scrap-properties

# 3. Scrap Property Details
pm2 start dist/workers/cron-fetch-property-details.js --name scrap-property-details

# 4. Upload Scrap Properties
pm2 start dist/workers/cron-push-external-api.js --name upload-scrap-properties

# View status
pm2 status

# View logs
pm2 logs

# View logs for specific cron job
pm2 logs scrap-properties

# Save configuration
pm2 save
pm2 startup
```

**Important Configuration for Scrap Properties:**

The `scrap-properties` cron job automatically handles **both Flatfox and Alloggiticino** based on your `.env` file settings:

```env
# Enable scrapers (both can be enabled at the same time)
ENABLE_FLATFOX=true
ENABLE_ALLOGGITICINO=true

# The scrap-properties cron will automatically:
# - Scrape Flatfox if ENABLE_FLATFOX=true
# - Scrape Alloggiticino if ENABLE_ALLOGGITICINO=true
# - Handle both in a single cron job execution
```

**How it works:**
- **Single PM2 process:** One `scrap-properties` cron job handles both scrapers
- **Automatic detection:** Reads `ENABLE_FLATFOX` and `ENABLE_ALLOGGITICINO` from `.env`
- **Sequential execution:** Runs Flatfox first (if enabled), then Alloggiticino (if enabled)
- **Independent schedules:** Each scraper runs on the same cron schedule but processes separately

**Note:** 
- **Pre-scraping** is optional - only start if using Flatfox two-phase mode
- **Scrap Properties** is a single cron job that handles both scrapers automatically
- All other cron jobs are required for the complete workflow
- Each cron job runs independently on its own schedule

### Cron Job Configuration

Configure all 5 cron jobs in `.env`:

```env
# Cron Schedules (5 separate cron jobs)
# 1. Pre-scraping (optional - only for Flatfox two-phase mode)
CRON_PRE_SCRAPING_SCHEDULE=0 0 * * *  # Daily at midnight

# 2. Scrap Properties (handles both Flatfox and Alloggiticino)
CRON_SCRAP_PROPERTIES_SCHEDULE=0 * * * *  # Every hour

# 3. Scrap Property Details
CRON_SCRAP_PROPERTY_DETAILS_SCHEDULE=*/5 * * * *  # Every 5 minutes

# 4. Upload Scrap Properties
CRON_UPLOAD_SCRAP_PROPERTIES_SCHEDULE=*/2 * * * *  # Every 2 minutes

# Batch Sizes
CRON_SCRAP_PROPERTY_DETAILS_BATCH_SIZE=10
CRON_UPLOAD_SCRAP_PROPERTIES_BATCH_SIZE=20

# Run on Startup (optional)
CRON_PRE_SCRAPING_RUN_ON_STARTUP=false
CRON_SCRAP_PROPERTIES_RUN_ON_STARTUP=false
CRON_SCRAP_PROPERTY_DETAILS_RUN_ON_STARTUP=false
CRON_UPLOAD_SCRAP_PROPERTIES_RUN_ON_STARTUP=false
```

### Cron Job Details

#### 1. Pre-scraping (Optional - Flatfox Two-Phase Mode)

- **Command:** `npm run cron:pre-scraping`
- **When to use:** Only if using Flatfox two-phase mode
- **What it does:**
  - Fetches property identifiers from Flatfox Pin API (`/api/v1/pin/`)
  - Stores minimal metadata in `initial_scraping` table with status = 0 (Pending)
  - Prevents duplicates using unique keys
- **Default schedule:** Daily at midnight
- **Required:** Only if `ENABLE_FLATFOX=true` and using two-phase mode

#### 2. Scrap Properties (Handles Both Scrapers)

- **Command:** `npm run cron:scrap-properties`
- **PM2 Command:** `pm2 start dist/workers/cron-fetch-listings.js --name scrap-properties`
- **What it does:**
  - **Single cron job** that handles both Flatfox and Alloggiticino automatically
  - **Alloggiticino:** Direct scraping from HTML pages (`alloggiticino.ch/appartamenti/`)
  - **Flatfox Standard Mode:** Direct scraping from listing API
  - **Flatfox Two-Phase Mode:** Processes pending entries from `initial_scraping` table (Phase 2)
- **How it handles both scrapers:**
  - Reads `ENABLE_FLATFOX` and `ENABLE_ALLOGGITICINO` from `.env` file
  - If `ENABLE_FLATFOX=true`: Runs Flatfox scraper
  - If `ENABLE_ALLOGGITICINO=true`: Runs Alloggiticino scraper
  - Both can run in the same cron execution if both are enabled
  - **No need for separate PM2 commands** - one command handles both
- **Default schedule:** Every hour
- **Required:** Yes (single cron job handles both scrapers based on `.env` configuration)

#### 3. Scrap Property Details

- **Command:** `npm run cron:scrap-property-details`
- **What it does:**
  - Reads draft queue entries
  - Fetches HTML from property URLs
  - Extracts complete property data
  - Updates queue status to pending
- **Default schedule:** Every 5 minutes
- **Required:** Yes

#### 4. Upload Scrap Properties

- **Command:** `npm run cron:upload-scrap-properties`
- **What it does:**
  - Reads pending queue entries
  - Sends bulk import to external API
  - Updates queue status to done/error
- **Default schedule:** Every 2 minutes
- **Required:** Yes

## 🏗️ Architecture

### Three-Step Processing Flow

```
┌─────────────────────────────────────┐
│ Step 1: Scrap Properties            │
│ - Scrapes from listing API          │
│ - Filters to last 3 months only    │
│ - Creates properties (basic data)   │
│ - Creates queue entries (draft)     │
└──────────────┬──────────────────────┘
               │
               ▼
┌─────────────────────────────────────┐
│ Step 2: Scrap Property Details       │
│ - Reads draft queue entries          │
│ - Fetches HTML from property URL    │
│ - Parses complete property data      │
│ - Updates property                  │
│ - Updates queue (pending)           │
└──────────────┬──────────────────────┘
               │
               ▼
┌─────────────────────────────────────┐
│ Step 3: Upload Scrap Properties     │
│ - Reads pending queue entries        │
│ - Bulk import to external API        │
│ - Updates queue (done/error)        │
└─────────────────────────────────────┘
```

### Queue Status Flow

```
draft → pending → done
  │        │
  └────────┴──→ error
```

### Clean Architecture Layers

```
src/
 ├── domain/              # Business entities and interfaces
 │   ├── entities/        # Property, Queue, InitialScraping
 │   └── interfaces/      # IScraper, IPropertyRepository, IQueueRepository
 ├── application/         # Business logic (use cases)
 │   └── usecases/        # FetchListingAPI, FetchPropertyDetails, PushToExternalAPI
 ├── infrastructure/      # External implementations
 │   ├── scrapers/        # Website-specific scrapers
 │   ├── db/             # PostgreSQL repositories
 │   └── queue/           # Queue management
 ├── workers/            # Cron job processes
 ├── cli/                # Command-line interface
 └── utils/              # Shared utilities
```

## 🔧 Available Scripts

```bash
npm run build                    # Compile TypeScript to JavaScript
npm run dev                      # Run in development mode with file watching
npm run migrate                  # Run database migrations
npm run db:generate              # Generate Prisma client
npm run db:studio                # Open Prisma Studio (database GUI)
npm run cron:pre-scraping        # Start pre-scraping cron job (Flatfox two-phase mode)
npm run cron:scrap-properties    # Start scrap properties cron job
npm run cron:scrap-property-details  # Start scrap property details cron job
npm run cron:upload-scrap-properties # Start upload scrap properties cron job
npm run cli                      # Run CLI tool (use with subcommands)
npm run lint                     # Run ESLint
npm run type-check               # Type check without building
```

## 🔍 Common Workflows

### Manual Full Processing

```bash
# Step 1: Scrape properties
npm run cli scrap-properties scraper=alloggiticino

# Step 2: Scrape property details
npm run cli scrap-property-details propertyId=42

# Step 3: Upload to external API
npm run cli upload-scrap-properties propertyId=42
```

### Retry Failed Operations

```bash
# Check queue status
npm run cli queue:status

# Retry a failed property
npm run cli queue:retry 45

# Check the property details
npm run cli property:show 45
```

## 🔍 Troubleshooting

### Database Connection Issues

```bash
# Verify PostgreSQL is running
pg_isready

# Check database exists
psql -U postgres -l
```

### Build Errors

```bash
# Regenerate Prisma client
npm run db:generate

# Clear and rebuild
rm -rf dist && npm run build
```

### Verify Installation

```bash
npm run cli help
```

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

### How to Contribute

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

### Development Guidelines

- Follow TypeScript best practices
- Maintain Clean Architecture principles
- Write clear commit messages
- Add tests for new features
- Update documentation as needed

## 🚀 Roadmap & Future Plans

We're continuously improving this project! Based on community feedback and adoption, we plan to expand the capabilities:

### 🗄️ Multi-Database Support (Coming Soon)

If this repository receives good response, we will add support for multiple databases:

- ✅ **PostgreSQL** (Current)
- 🔄 **MongoDB** - Full support with dynamic configuration
- 🔄 **MySQL** - Full support with dynamic configuration
- 🔄 **SQLite** - For lightweight deployments
- 🔄 **Other popular databases** - Based on community requests

**How it will work:**
- Simply set your database type in configuration
- All database operations will be handled automatically
- No code changes needed - just configuration updates
- Production-ready with optimized queries for each database

### 🌐 Additional Website Scrapers (Coming Soon)

We plan to add support for more real estate websites:

- ✅ **Flatfox** (Current)
- ✅ **Alloggiticino** (Current)
- 🔄 **More major real estate platforms** - Based on demand
- 🔄 **Dynamic scraper configuration** - Easy to add new sources
- 🔄 **Universal scraper adapter** - Support for any website with simple config

**How it will work:**
- Add new scrapers through simple configuration files
- No code changes required for new websites
- Dynamic scraper detection and routing
- Production-ready with built-in error handling

### ⚙️ Dynamic Configuration System

All future features will be **fully dynamic** and **configuration-driven**:

- **Database Selection**: Choose your database via config
- **Scraper Selection**: Enable/disable scrapers via config
- **API Integration**: Configure multiple external APIs
- **Custom Workflows**: Define your own processing pipelines
- **Production Ready**: All features tested and optimized for production

**Benefits:**
- ✅ Zero code changes needed
- ✅ Simple configuration updates
- ✅ Production-ready out of the box
- ✅ Easy to scale and maintain

### 📊 How to Support This Project

If you find this project useful:

- ⭐ **Star this repository** - Help us reach more developers
- 🐛 **Report issues** - Help us improve
- 💡 **Suggest features** - Tell us what you need
- 🤝 **Contribute** - Pull requests are welcome!

**The more stars and engagement we get, the faster we'll implement these features!**

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 👥 Authors

**codiexy** & **jaryaltester**

Built with passion and dedication to create a production-ready web scraping solution.

## 🙏 Acknowledgments

- Built with [TypeScript](https://www.typescriptlang.org/)
- Database management with [Prisma](https://www.prisma.io/)
- Web scraping with [Cheerio](https://cheerio.js.org/) and [Playwright](https://playwright.dev/)
- Process management with [PM2](https://pm2.keymetrics.io/)

---

<div align="center">

**Made with ❤️ by codiexy & jaryaltester using Clean Architecture principles**

⭐ **Star this repo if you find it helpful!**

**Help us grow - Your support drives our roadmap! 🚀**

</div>
