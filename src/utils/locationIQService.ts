import axios from 'axios';
import type { Logger } from 'pino';
import type { IAddressRepository } from '../domain/interfaces/IAddressRepository.js';
import type { Address } from '../domain/entities/Address.js';
import { isAddressCacheValid, parsedAddressToAddress } from '../domain/entities/Address.js';

/**
 * LocationIQ Reverse Geocoding Response
 */
export interface LocationIQAddress {
  place_id: string;
  licence: string;
  powered_by: string;
  osm_type: string;
  osm_id: string;
  lat: string;
  lon: string;
  display_name: string;
  address: {
    house_number?: string;
    road?: string;
    residential?: string;
    suburb?: string;
    city?: string;
    state?: string;
    postcode?: string;
    country?: string;
    country_code?: string;
    house_name?: string;
    neighbourhood?: string;
    village?: string;
    town?: string;
    municipality?: string;
    county?: string;
    region?: string;
  };
  boundingbox: string[];
}

/**
 * Parsed address from LocationIQ
 */
export interface ParsedAddress {
  street: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
  countryCode?: string;
  fullAddress: string;
}

/**
 * LocationIQ Search/Forward Geocoding Response
 */
export interface LocationIQSearchResult {
  place_id: string;
  licence: string;
  osm_type: string;
  osm_id: string;
  boundingbox: string[];
  lat: string;
  lon: string;
  display_name: string;
  class?: string;
  type?: string;
  importance?: number;
  icon?: string;
  address?: Record<string, string>;
}

/**
 * LocationIQ Autocomplete Response
 */
export interface LocationIQAutocompleteResult {
  place_id: string;
  osm_id: string;
  osm_type: string;
  licence: string;
  lat: string;
  lon: string;
  boundingbox: string[];
  class?: string;
  type?: string;
  display_name: string;
  display_place: string;
  display_address: string;
  address?: Record<string, string>;
}

/**
 * LocationIQ Directions Response
 */
export interface LocationIQDirectionsRoute {
  weight: number;
  duration: number;
  distance: number;
  steps: Array<{
    distance: number;
    duration: number;
    geometry: string;
    weight: number;
    name: string;
    hint?: string;
    locations?: number[][];
  }>;
  geometry: string;
  weight_name: string;
  summary?: string;
}

export interface LocationIQDirectionsResponse {
  code: string;
  routes: LocationIQDirectionsRoute[];
  waypoints?: Array<{
    hint: string;
    distance: number;
    location: number[];
    name: string;
  }>;
}

/**
 * LocationIQ Service for Reverse Geocoding, Forward Geocoding, Autocomplete, and Directions
 * Includes caching layer to minimize API calls
 */
export class LocationIQService {
  private readonly apiKey: string;
  private readonly baseUrl = 'https://us1.locationiq.com/v1';
  private readonly logger?: Logger;
  private readonly addressRepository?: IAddressRepository;
  
  // Rate limiting: Track last API call time to ensure minimum delay between calls
  private lastApiCallTime: number = 0;
  private readonly minDelayBetweenCalls: number = 1200; // Minimum 1.2 seconds between API calls (for free tier: 60 requests/minute = 1 request/second, with safety buffer)

  constructor(
    apiKey: string,
    logger?: Logger,
    addressRepository?: IAddressRepository
  ) {
    this.apiKey = apiKey;
    this.logger = logger;
    this.addressRepository = addressRepository;
  }

  /**
   * Ensure minimum delay between API calls to respect rate limits
   * Free tier: 60 requests/minute = 1 request/second
   */
  private async ensureRateLimit(): Promise<void> {
    const now = Date.now();
    const timeSinceLastCall = now - this.lastApiCallTime;
    
    if (timeSinceLastCall < this.minDelayBetweenCalls) {
      const delay = this.minDelayBetweenCalls - timeSinceLastCall;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    
    this.lastApiCallTime = Date.now();
  }

  /**
   * Make API call with retry logic for rate limiting (429 errors)
   */
  private async makeApiCallWithRetry<T>(
    apiCall: () => Promise<T>,
    maxRetries: number = 3
  ): Promise<T | null> {
    let lastError: Error | null = null;
    
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        // Ensure rate limit before making call
        await this.ensureRateLimit();
        
        return await apiCall();
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        // Check if it's a rate limit error (429)
        if (axios.isAxiosError(error) && error.response?.status === 429) {
          const retryAfter = error.response.headers['retry-after'];
          const delay = retryAfter 
            ? parseInt(retryAfter, 10) * 1000 
            : Math.pow(2, attempt) * 1000; // Exponential backoff: 2s, 4s, 8s
          
          this.logger?.warn(
            {
              attempt: attempt + 1,
              maxRetries,
              delay,
              retryAfter,
            },
            'Rate limited (429), retrying after delay'
          );
          
          // Wait before retry
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        
        // For other errors, don't retry
        throw error;
      }
    }
    
    // All retries failed
    this.logger?.error(
      {
        maxRetries,
        error: lastError?.message,
      },
      'API call failed after all retries'
    );
    
    return null;
  }

  /**
   * Reverse geocode coordinates to get full address details
   * Cache-first strategy: Checks cache before calling API
   * @param lat Latitude
   * @param lon Longitude
   * @returns Parsed address object or null if failed
   */
  async reverseGeocode(lat: number, lon: number): Promise<ParsedAddress | null> {
    if (!this.apiKey || this.apiKey === 'your-locationiq-api-key-here') {
      this.logger?.warn('LocationIQ API key not configured, skipping reverse geocoding');
      return null;
    }

    // Cache-first: Check if we have cached data
    if (this.addressRepository) {
      try {
        const cached = await this.addressRepository.findByCoordinates(lat, lon);
        if (cached && cached.updatedAt) {
          const isValid = isAddressCacheValid(cached.updatedAt);
          
          if (isValid) {
            this.logger?.debug(
              { lat, lon, cachedAt: cached.updatedAt },
              'Returning cached reverse geocoding result'
            );
            
            // Convert cached address to ParsedAddress
            return {
              street: cached.street || '',
              city: cached.city || '',
              state: cached.state || '',
              zipCode: cached.zipCode || '',
              country: cached.country || '',
              countryCode: cached.countryCode,
              fullAddress: cached.fullAddress || '',
            };
          } else {
            this.logger?.debug(
              { lat, lon, cachedAt: cached.updatedAt },
              'Cached reverse geocoding result expired, fetching fresh data'
            );
          }
        }
      } catch (cacheError) {
        this.logger?.warn(
          { error: cacheError instanceof Error ? cacheError.message : String(cacheError) },
          'Cache lookup failed, proceeding with API call'
        );
      }
    }

    // Cache miss or expired: Fetch from API with retry logic
    const apiResult = await this.makeApiCallWithRetry(async () => {
      const url = `${this.baseUrl}/reverse`;
      const params = {
        key: this.apiKey,
        lat: lat.toString(),
        lon: lon.toString(),
        format: 'json',
        addressdetails: '1',
        zoom: '18', // Higher zoom for more detailed address
      };

      this.logger?.debug({ lat, lon }, 'Calling LocationIQ reverse geocoding API');

      const response = await axios.get<LocationIQAddress>(url, {
        params,
        timeout: 10000, // 10 second timeout
      });

      return response.data;
    });

    if (!apiResult) {
      return null;
    }

    try {
      const parsedAddress = this.parseAddressResponse(apiResult);

      // Cache the result (UPSERT) - Save complete raw LocationIQ API response
      if (this.addressRepository && parsedAddress) {
        try {
          // Save the complete raw LocationIQ API response in addressData field
          const rawResponse = JSON.parse(JSON.stringify(apiResult)); // Deep clone to ensure complete response
          
          const addressData = parsedAddressToAddress(
            parsedAddress,
            lat,
            lon,
            undefined, // No searchQuery for reverse geocoding
            rawResponse as Record<string, unknown> // Complete LocationIQ API response
          );
          
          await this.addressRepository.upsert(addressData);
          
          this.logger?.debug(
            { 
              lat, 
              lon,
              responseFields: Object.keys(rawResponse),
              hasAddressData: !!addressData.addressData
            },
            'Cached reverse geocoding result with complete LocationIQ API response'
          );
        } catch (cacheError) {
          this.logger?.warn(
            { error: cacheError instanceof Error ? cacheError.message : String(cacheError) },
            'Failed to cache reverse geocoding result'
          );
        }
      }

      return parsedAddress;
    } catch (error) {
      this.logger?.error(
        { lat, lon, error: error instanceof Error ? error.message : String(error) },
        'Failed to parse reverse geocoding response'
      );
      return null;
    }
  }

  /**
   * Parse LocationIQ response to our address format
   * @param data LocationIQ API response
   * @returns Parsed address object
   */
  private parseAddressResponse(data: LocationIQAddress): ParsedAddress {
    const addr = data.address;

    // Build street address
    let street = '';
    const streetParts: string[] = [];
    if (addr.house_number) streetParts.push(addr.house_number);
    if (addr.house_name) streetParts.push(addr.house_name);
    if (addr.road) streetParts.push(addr.road);
    if (addr.residential) streetParts.push(addr.residential);
    street = streetParts.filter(Boolean).join(' ').trim();

    // Get city (prefer city, fallback to town, village, municipality)
    const city =
      addr.city ||
      addr.town ||
      addr.village ||
      addr.municipality ||
      addr.suburb ||
      addr.neighbourhood ||
      '';

    // Get state (prefer state, fallback to region, county)
    const state = addr.state || addr.region || addr.county || '';

    // Get zip code
    const zipCode = addr.postcode || '';

    // Get country
    const country = addr.country || '';
    const countryCode = addr.country_code?.toUpperCase() || '';

    return {
      street: street || '',
      city: city || '',
      state: state || '',
      zipCode: zipCode || '',
      country: country || '',
      countryCode: countryCode || undefined,
      fullAddress: data.display_name || '',
    };
  }

  /**
   * Forward geocode (search) - Convert address/place name to coordinates
   * Cache-first strategy: Checks cache before calling API
   * @param query Address or place name to search for
   * @param limit Maximum number of results to return (default: 10)
   * @returns Array of search results with coordinates and address details
   */
  async search(
    query: string,
    limit: number = 10
  ): Promise<LocationIQSearchResult[]> {
    if (!this.apiKey || this.apiKey === 'your-locationiq-api-key-here') {
      this.logger?.warn('LocationIQ API key not configured, skipping search');
      return [];
    }

    // Cache-first: Check if we have cached data for the first result
    // Note: We cache the first result only, full search results may vary
    if (this.addressRepository && limit >= 1) {
      try {
        const cached = await this.addressRepository.findBySearchQuery(query);
        if (cached && cached.updatedAt) {
          const isValid = isAddressCacheValid(cached.updatedAt);
          
          if (isValid && cached.latitude !== undefined && cached.longitude !== undefined) {
            this.logger?.debug(
              { query, cachedAt: cached.updatedAt },
              'Returning cached forward geocoding result'
            );
            
            // Convert cached address to search result format
            // If we have the full LocationIQ response in addressData, use it; otherwise construct from cached fields
            let cachedResult: LocationIQSearchResult;
            
            if (cached.addressData) {
              // Use the complete stored LocationIQ API response
              cachedResult = cached.addressData as unknown as LocationIQSearchResult;
              this.logger?.debug(
                { query, cachedAt: cached.updatedAt },
                'Returning cached forward geocoding result with complete stored API response'
              );
            } else {
              // Fallback: construct from cached fields (backward compatibility)
              cachedResult = {
                place_id: cached.id?.toString() || '',
                licence: 'https://locationiq.com/attribution',
                osm_type: 'cached',
                osm_id: cached.id?.toString() || '',
                boundingbox: [],
                lat: cached.latitude.toString(),
                lon: cached.longitude.toString(),
                display_name: cached.fullAddress || '',
                address: {
                  street: cached.street || '',
                  city: cached.city || '',
                  state: cached.state || '',
                  postcode: cached.zipCode || '',
                  country: cached.country || '',
                  country_code: cached.countryCode || '',
                },
              };
              this.logger?.debug(
                { query, cachedAt: cached.updatedAt },
                'Returning cached forward geocoding result (constructed from fields, no full response stored)'
              );
            }
            
            // Return cached result + fetch additional results if limit > 1
            if (limit === 1) {
              return [cachedResult];
            }
            // For multiple results, return cached as first result and fetch more
          } else {
            this.logger?.debug(
              { query, cachedAt: cached.updatedAt },
              'Cached forward geocoding result expired, fetching fresh data'
            );
          }
        }
      } catch (cacheError) {
        this.logger?.warn(
          { error: cacheError instanceof Error ? cacheError.message : String(cacheError) },
          'Cache lookup failed, proceeding with API call'
        );
      }
    }

    // Cache miss or expired: Fetch from API
    try {
      const apiResult = await this.makeApiCallWithRetry(async () => {
        const url = `${this.baseUrl}/search`;
        const params = {
          key: this.apiKey,
          q: query,
          format: 'json',
          limit: limit.toString(),
          addressdetails: '1',
        };

        this.logger?.debug({ query, limit }, 'Calling LocationIQ search API');

        const response = await axios.get<LocationIQSearchResult[]>(url, {
          params,
          timeout: 10000,
        });

        return response.data;
      });

      if (!apiResult) {
        return [];
      }

      const results = apiResult;

      // Cache the first result (UPSERT) - Save complete raw LocationIQ API response
      if (this.addressRepository && results.length > 0) {
        try {
          const firstResult = results[0];
          const lat = parseFloat(firstResult.lat);
          const lon = parseFloat(firstResult.lon);
          
          if (!isNaN(lat) && !isNaN(lon)) {
            // Save the complete raw LocationIQ API response in addressData field
            const rawResponse = JSON.parse(JSON.stringify(firstResult)); // Deep clone to ensure complete response
            
            const addressData: Address = {
              street: firstResult.address?.road || firstResult.address?.street || undefined,
              city: firstResult.address?.city || firstResult.address?.town || firstResult.address?.village || undefined,
              state: firstResult.address?.state || firstResult.address?.region || undefined,
              zipCode: firstResult.address?.postcode || undefined,
              country: firstResult.address?.country || undefined,
              countryCode: firstResult.address?.country_code?.toUpperCase() || undefined,
              latitude: lat,
              longitude: lon,
              fullAddress: firstResult.display_name || undefined,
              addressData: rawResponse as Record<string, unknown>, // Complete LocationIQ API response
              searchQuery: query,
            };
            
            await this.addressRepository.upsert(addressData);
            
            this.logger?.debug(
              { 
                query, 
                lat, 
                lon,
                responseFields: Object.keys(rawResponse),
                hasAddressData: !!addressData.addressData
              },
              'Cached forward geocoding result with complete LocationIQ API response'
            );
          }
        } catch (cacheError) {
          this.logger?.warn(
            { error: cacheError instanceof Error ? cacheError.message : String(cacheError) },
            'Failed to cache forward geocoding result'
          );
        }
      }

      return results;
    } catch (error) {
      this.logger?.error(
        {
          query,
          limit,
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to process LocationIQ search result'
      );
      return [];
    }
  }

  /**
   * Autocomplete - Get address suggestions as user types
   * @param query Partial address or place name
   * @param limit Maximum number of suggestions (default: 5)
   * @param dedupe Whether to deduplicate results (default: true)
   * @returns Array of autocomplete suggestions
   */
  async autocomplete(
    query: string,
    limit: number = 5,
    dedupe: boolean = true
  ): Promise<LocationIQAutocompleteResult[]> {
    if (!this.apiKey || this.apiKey === 'your-locationiq-api-key-here') {
      this.logger?.warn('LocationIQ API key not configured, skipping autocomplete');
      return [];
    }

    try {
      const url = 'https://api.locationiq.com/v1/autocomplete';
      const params = {
        key: this.apiKey,
        q: query,
        limit: limit.toString(),
        dedupe: dedupe ? '1' : '0',
        addressdetails: '1',
      };

      this.logger?.debug(
        { query, limit, dedupe },
        'Calling LocationIQ autocomplete API'
      );

      const response = await axios.get<LocationIQAutocompleteResult[]>(url, {
        params,
        timeout: 10000,
      });

      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        this.logger?.error(
          {
            query,
            limit,
            dedupe,
            status: error.response?.status,
            error: error.message,
            responseData: error.response?.data,
          },
          'LocationIQ autocomplete failed'
        );
      } else {
        this.logger?.error(
          {
            query,
            limit,
            dedupe,
            error: error instanceof Error ? error.message : String(error),
          },
          'LocationIQ autocomplete error'
        );
      }
      return [];
    }
  }

  /**
   * Get directions/routing between multiple points
   * @param coordinates Array of [lon, lat] coordinate pairs (at least 2 points)
   * @param profile Routing profile: 'driving', 'walking', 'cycling' (default: 'driving')
   * @param options Additional routing options
   * @returns Directions response with routes
   */
  async directions(
    coordinates: Array<[number, number]>,
    profile: 'driving' | 'walking' | 'cycling' = 'driving',
    options: {
      steps?: boolean;
      alternatives?: boolean;
      geometries?: 'polyline' | 'geojson' | 'geobuf';
      overview?: 'simplified' | 'full' | 'false';
      annotations?: boolean;
    } = {}
  ): Promise<LocationIQDirectionsResponse | null> {
    if (!this.apiKey || this.apiKey === 'your-locationiq-api-key-here') {
      this.logger?.warn('LocationIQ API key not configured, skipping directions');
      return null;
    }

    if (coordinates.length < 2) {
      this.logger?.warn('Directions requires at least 2 coordinate points');
      return null;
    }

    try {
      // Format coordinates as semicolon-separated "lon,lat" pairs
      const coordinatesStr = coordinates
        .map(([lon, lat]) => `${lon},${lat}`)
        .join(';');

      const url = `${this.baseUrl}/directions/${profile}/${coordinatesStr}`;
      const params: Record<string, string> = {
        key: this.apiKey,
        steps: options.steps !== false ? 'true' : 'false',
        alternatives: options.alternatives === true ? 'true' : 'false',
        geometries: options.geometries || 'polyline',
        overview: options.overview || 'full',
      };

      if (options.annotations !== undefined) {
        params.annotations = options.annotations ? 'true' : 'false';
      }

      this.logger?.debug(
        { coordinates: coordinates.length, profile, options },
        'Calling LocationIQ directions API'
      );

      const response = await axios.get<LocationIQDirectionsResponse>(url, {
        params,
        timeout: 30000, // Longer timeout for directions
      });

      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        this.logger?.error(
          {
            coordinates: coordinates.length,
            profile,
            options,
            status: error.response?.status,
            error: error.message,
            responseData: error.response?.data,
          },
          'LocationIQ directions failed'
        );
      } else {
        this.logger?.error(
          {
            coordinates: coordinates.length,
            profile,
            options,
            error: error instanceof Error ? error.message : String(error),
          },
          'LocationIQ directions error'
        );
      }
      return null;
    }
  }
}

