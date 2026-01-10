import type { ParsedAddress } from '../../utils/locationIQService.js';

/**
 * Address entity for caching geocoding results
 */
export interface Address {
  id?: number;
  street?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  countryCode?: string;
  latitude?: number;
  longitude?: number;
  fullAddress?: string;
  addressData?: Record<string, unknown>; // Full LocationIQ response
  searchQuery?: string; // For forward geocoding (address → coordinates)
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * Check if an address cache entry is still valid (not older than 3 months)
 */
export function isAddressCacheValid(updatedAt: Date): boolean {
  const threeMonthsAgo = new Date();
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  return updatedAt >= threeMonthsAgo;
}

/**
 * Convert ParsedAddress to Address entity
 */
export function parsedAddressToAddress(
  parsed: ParsedAddress,
  lat?: number,
  lng?: number,
  searchQuery?: string,
  addressData?: Record<string, unknown>
): Address {
  return {
    street: parsed.street || undefined,
    city: parsed.city || undefined,
    state: parsed.state || undefined,
    zipCode: parsed.zipCode || undefined,
    country: parsed.country || undefined,
    countryCode: parsed.countryCode || undefined,
    latitude: lat,
    longitude: lng,
    fullAddress: parsed.fullAddress || undefined,
    addressData,
    searchQuery: searchQuery || undefined,
  };
}

