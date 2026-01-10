-- CreateTable
CREATE TABLE "properties" (
    "id" SERIAL NOT NULL,
    "title" VARCHAR(500) NOT NULL,
    "description" TEXT,
    "price" DECIMAL(12,2),
    "other_data" JSONB NOT NULL,
    "status" VARCHAR(50),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "properties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "queues" (
    "id" SERIAL NOT NULL,
    "property_id" INTEGER NOT NULL,
    "error" JSONB,
    "status" VARCHAR(20) NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "queues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "options" (
    "id" SERIAL NOT NULL,
    "key" VARCHAR(255) NOT NULL,
    "value" TEXT NOT NULL,
    "status" VARCHAR(50),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "initial_scraping" (
    "id" SERIAL NOT NULL,
    "fk" BIGINT,
    "scraper" VARCHAR(50) NOT NULL DEFAULT 'flatfox',
    "other_data" JSONB NOT NULL,
    "status" INTEGER NOT NULL DEFAULT 0,
    "uniqueKey" VARCHAR(255),
    "uniqueValue" VARCHAR(255),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "initial_scraping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "addresses" (
    "id" SERIAL NOT NULL,
    "street" VARCHAR(500),
    "city" VARCHAR(255),
    "state" VARCHAR(255),
    "zip_code" VARCHAR(50),
    "country" VARCHAR(100),
    "country_code" VARCHAR(10),
    "latitude" DECIMAL(10,8),
    "longitude" DECIMAL(11,8),
    "full_address" TEXT,
    "address_data" JSONB,
    "search_query" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "addresses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_properties_status" ON "properties"("status");

-- CreateIndex
CREATE INDEX "idx_properties_created_at" ON "properties"("created_at");

-- CreateIndex
CREATE INDEX "idx_queue_status" ON "queues"("status");

-- CreateIndex
CREATE INDEX "idx_queue_property_id" ON "queues"("property_id");

-- CreateIndex
CREATE INDEX "idx_queue_status_created_at" ON "queues"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "options_key_key" ON "options"("key");

-- CreateIndex
CREATE INDEX "idx_option_key" ON "options"("key");

-- CreateIndex
CREATE INDEX "idx_option_status" ON "options"("status");

-- CreateIndex
CREATE INDEX "idx_initial_scraping_status" ON "initial_scraping"("status");

-- CreateIndex
CREATE INDEX "idx_initial_scraping_fk" ON "initial_scraping"("fk");

-- CreateIndex
CREATE INDEX "idx_initial_scraping_scraper" ON "initial_scraping"("scraper");

-- CreateIndex
CREATE INDEX "idx_initial_scraping_status_scraper" ON "initial_scraping"("status", "scraper");

-- CreateIndex
CREATE INDEX "idx_initial_scraping_unique" ON "initial_scraping"("uniqueKey", "uniqueValue");

-- CreateIndex
CREATE INDEX "idx_address_coordinates" ON "addresses"("latitude", "longitude");

-- CreateIndex
CREATE INDEX "idx_address_location" ON "addresses"("city", "state", "zip_code");

-- CreateIndex
CREATE INDEX "idx_address_search_query" ON "addresses"("search_query");

-- CreateIndex
CREATE INDEX "idx_address_updated_at" ON "addresses"("updated_at");

-- AddForeignKey
ALTER TABLE "queues" ADD CONSTRAINT "queues_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
