/**
 * API Payload Format Configuration
 * 
 * This file defines the structure and format of the payload sent to the external API.
 * Modify this configuration to match your API requirements.
 */

/**
 * Address structure for API payload
 */
export interface AddressPayload {
  street: string;
  city: string;
  state: string;
  zipCode: string;
  country: string; // Added country field
}

/**
 * Location structure for API payload (GeoJSON Point)
 */
export interface LocationPayload {
  type: 'Point';
  coordinates: [number, number]; // [longitude, latitude]
}

/**
 * Pricing structure for API payload
 */
export interface PricingPayload {
  rent: number | null;
  deposit: number | null;
  utilities: number | null; // Added utilities field
  currency: string; // Added currency field (e.g., 'USD', 'CHF', 'EUR')
}

/**
 * Property details structure for API payload
 */
export interface PropertyDetailsPayload {
  bedrooms: number | null;
  bathrooms: number | null;
  squareFootage: number | null;
  propertyType: string;
  yearBuilt: number | null;
  yearRenovated?: number | null;
  floor?: number | null;
  parking: boolean | null; // Added parking field
  petFriendly: boolean | null; // Added petFriendly field
  furnished: boolean | null; // Added furnished field
  propertyId?: string | number;
  reference?: string;
}

/**
 * Image structure for API payload
 */
export interface ImagePayload {
  url: string;
  caption: string;
  isPrimary: boolean;
}

/**
 * Availability structure for API payload
 */
export interface AvailabilityPayload {
  status: string; // 'available', 'rented', 'unavailable', etc.
  availableFrom: string | null; // ISO date string or null
  leaseTerm: string | null; // e.g., '12 months', null if not specified
}

/**
 * Contact structure for API payload
 */
export interface ContactPayload {
  name: string | null;
  phone: string | null;
  email: string | null;
}

/**
 * Complete apartment payload structure
 */
export interface ApartmentPayload {
  title: string;
  description: string;
  address: AddressPayload;
  location: LocationPayload;
  pricing: PricingPayload;
  propertyDetails: PropertyDetailsPayload;
  amenities: string[]; // Array of amenity strings
  images: ImagePayload[];
  availability: AvailabilityPayload;
  contact: ContactPayload;
  tags: string[]; // Array of tag strings
  external_url: string; // Property details URL from scraper
}

/**
 * Bulk import payload structure
 */
export interface BulkImportPayload {
  apartments: ApartmentPayload[];
  downloadAssets: boolean;
}

import { apiPayloadDefaults } from './configLoader.js';

/**
 * Default values for optional fields
 * Loaded from config/json/api-payload-defaults.json
 */
export const API_PAYLOAD_DEFAULTS = apiPayloadDefaults;

