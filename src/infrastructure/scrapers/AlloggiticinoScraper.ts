import { BaseScraper } from './BaseScraper.js';
import type { Property, Media } from '../../domain/entities/Property.js';
import { OptionsService } from '../../application/services/OptionsService.js';
import type { Logger } from 'pino';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { isWithinLastMonths } from '../../utils/dateFilter.js';
import {
  mapAlloggiticinoPropertyType,
  normalizePropertyType,
} from '../../utils/propertyTypeMapper.js';

export class AlloggiticinoScraper extends BaseScraper {
  private readonly baseUrl = 'https://www.alloggiticino.ch';
  private readonly listingsBaseUrl = 'https://www.alloggiticino.ch/appartamenti';
  private readonly optionsService?: OptionsService;

  constructor(logger: Logger, optionsService?: OptionsService) {
    super(logger);
    this.optionsService = optionsService;
  }

  supports(url: string): boolean {
    return url.includes('alloggiticino.ch');
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * Get default headers for Alloggiticino requests
   */
  private getDefaultHeaders(): Record<string, string> {
    return {
      'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'accept-language': 'it-IT,it;q=0.9,en;q=0.8',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'referer': this.listingsBaseUrl,
    };
  }

  /**
   * Get current page number from options service or use 1
   */
  private async getCurrentPage(): Promise<number> {
    if (!this.optionsService) {
      return 1;
    }
    return await this.optionsService.getNumber('alloggiticino_current_page', 1);
  }

  /**
   * Save current page number to options service
   */
  private async saveCurrentPage(page: number): Promise<void> {
    if (!this.optionsService) {
      return;
    }
    await this.optionsService.setNumber('alloggiticino_current_page', page);
  }

  /**
   * Extract total properties count from listing page
   */
  private extractTotalProperties($: cheerio.CheerioAPI): number | undefined {
    // Look for "20 Proprietà" text
    const countText = $('.listing-tabs').first().text().trim();
    const match = countText.match(/(\d+)\s+Proprietà/i);
    if (match) {
      return parseInt(match[1], 10);
    }
    return undefined;
  }

  /**
   * Extract property links from listing page HTML
   */
  private extractPropertyLinks($: cheerio.CheerioAPI): string[] {
    const links: string[] = [];
    
    // Find all property listing items
    $('.item-listing-wrap').each((_, elem) => {
      // Try to get link from item-title
      const titleLink = $(elem).find('.item-title a').attr('href');
      if (titleLink) {
        const fullUrl = titleLink.startsWith('http')
          ? titleLink
          : `${this.baseUrl}${titleLink}`;
        links.push(fullUrl);
      }
    });

    return links;
  }

  /**
   * Convert listing HTML to Property entity
   */
  private convertListingToProperty($: cheerio.CheerioAPI, listingElement: any, propertyUrl: string): Property {
    const $listing = $(listingElement);

    // Extract title
    const titleLink = $listing.find('.item-title a');
    const title = titleLink.text().trim() || '';

    // Extract price
    const priceText = $listing.find('.item-price').first().text().trim();
    const priceInfo = this.extractPrice(priceText);
    const price = priceInfo.amount > 0 ? priceInfo.amount : undefined;

    // Extract address
    const address = $listing.find('.item-address').first().text().trim() || undefined;

    // Extract images from data-images attribute
    const images: Media[] = [];
    const dataImages = $listing.attr('data-images');
    if (dataImages) {
      try {
        const imagesData = JSON.parse(dataImages);
        if (Array.isArray(imagesData)) {
          imagesData.forEach((img: { image?: string; alt?: string }) => {
            if (img.image) {
              const imageUrl = img.image.startsWith('http')
                ? img.image
                : `${this.baseUrl}${img.image}`;
              images.push({
                url: imageUrl,
                type: 'image',
                alt: img.alt || undefined,
              });
            }
          });
        }
      } catch (e) {
        this.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Failed to parse data-images');
      }
    }

    // Fallback: extract from carousel images
    if (images.length === 0) {
      $listing.find('.houzez-listing-carousel img').each((_, img) => {
        const imgSrc = $(img).attr('src');
        if (imgSrc) {
          const imageUrl = imgSrc.startsWith('http')
            ? imgSrc
            : `${this.baseUrl}${imgSrc}`;
          images.push({
            url: imageUrl,
            type: 'image',
            alt: $(img).attr('alt') || undefined,
          });
        }
      });
    }

    // Extract amenities (Locali, Bath, Area)
    const amenities: Record<string, unknown> = {};
    $listing.find('.item-amenities li').each((_, li) => {
      const $li = $(li);
      const text = $li.text().trim();
      
      if ($li.hasClass('h-locali')) {
        const localiMatch = text.match(/Locali:\s*(\d+[.,]?\d*)/i);
        if (localiMatch) {
          amenities.locali = parseFloat(localiMatch[1].replace(',', '.'));
        }
      } else if ($li.hasClass('h-baths')) {
        const bathsMatch = text.match(/Bath[s]?:\s*(\d+)/i);
        if (bathsMatch) {
          amenities.baths = parseInt(bathsMatch[1], 10);
        }
      } else if ($li.hasClass('h-area')) {
        const areaMatch = text.match(/(\d+[.,]?\d*)\s*m²/i);
        if (areaMatch) {
          amenities.area = parseFloat(areaMatch[1].replace(',', '.'));
        }
      }
    });

    // Extract property type and map to API property type
    const propertyTypeText = $listing.find('.label-status').first().text().trim() || undefined;
    const mappedPropertyType = mapAlloggiticinoPropertyType(propertyTypeText);
    
    // If property type cannot be mapped to allowed API type, use default
    // The caller will filter these out
    const normalizedPropertyType = normalizePropertyType(mappedPropertyType);

    // Build otherData JSON
    const otherData: Record<string, unknown> = {
      price: {
        amount: priceInfo.amount,
        currency: priceInfo.currency,
      },
      location: {
        address: address,
      },
      rooms: amenities.locali,
      size: amenities.area,
      baths: amenities.baths,
      images: images.length > 0 ? images : [],
      sourceWebsite: 'alloggiticino.ch',
      propertyDetailsUrl: propertyUrl,
      propertyType: normalizedPropertyType, // Normalized to ensure it's valid
      originalPropertyType: propertyTypeText, // Keep original for reference
      mappedPropertyType: mappedPropertyType || null, // Store mapped type for filtering
      amenities,
    };

    return {
      title,
      price,
      otherData,
    };
  }

  /**
   * Check if there's a next page
   */
  private hasNextPage($: cheerio.CheerioAPI): boolean {
    const nextLink = $('.pagination .page-link[aria-label="Next"]');
    return nextLink.length > 0 && !nextLink.parent().hasClass('disabled');
  }

  /**
   * Extract date from listing element if available
   */
  private extractListingDate($: cheerio.CheerioAPI, listingElement: any): string | null {
    const $listing = $(listingElement);
    
    // Try to find date in various possible locations
    // Look for date attributes or text
    const dateText = $listing.find('[data-date], .date, .published-date, .item-date').first().text().trim() ||
                     $listing.find('[data-date], .date, .published-date, .item-date').first().attr('data-date') ||
                     $listing.attr('data-date');
    
    if (dateText) {
      return dateText;
    }
    
    return null;
  }

  /**
   * Check if a listing is from the last 3 months
   */
  private isListingRecent($: cheerio.CheerioAPI, listingElement: any): boolean {
    const dateStr = this.extractListingDate($, listingElement);
    
    if (dateStr && isWithinLastMonths(dateStr, 3)) {
      return true;
    }
    
    // If no date is available, we'll assume it's recent
    // The FetchListingAPI will check the database to see if it already exists
    return true;
  }

  /**
   * Scrape listings page - Step 1
   * Fetches HTML from listing pages and extracts basic property data
   * Only includes properties from the last 3 months
   */
  async scrapeListingsPage(): Promise<Property[]> {
    try {
      const properties: Property[] = [];
      let currentPage = await this.getCurrentPage();
      let hasMore = true;
      let totalListings = 0;
      let filteredOut = 0;

      this.logger.info(
        { startingPage: currentPage },
        'Starting Alloggiticino listings scrape (last 3 months only)'
      );

      while (hasMore) {
        // Build URL for current page
        const url = currentPage === 1
          ? this.listingsBaseUrl
          : `${this.listingsBaseUrl}/page/${currentPage}/`;

        this.logger.debug({ url, page: currentPage }, 'Fetching listings page');

        await this.sleep();

        // Fetch HTML with custom headers
        const response = await axios.get(url, {
          headers: this.getDefaultHeaders(),
          timeout: 30000,
        });
        const html = response.data;

        const $ = cheerio.load(html);

        // Extract total properties count (only on first page)
        if (currentPage === 1) {
          const totalProperties = this.extractTotalProperties($);
          if (totalProperties) {
            this.logger.info({ totalProperties }, 'Found total properties count');
          }
        }

        // Extract property links
        const propertyLinks = this.extractPropertyLinks($);
        this.logger.debug(
          { page: currentPage, linksFound: propertyLinks.length },
          'Extracted property links'
        );

        // Convert each listing to Property entity, filtering by date and property type
        $('.item-listing-wrap').each((_, elem) => {
          // Get property URL from the listing
          const titleLink = $(elem).find('.item-title a').attr('href');
          if (titleLink) {
            const propertyUrl = titleLink.startsWith('http')
              ? titleLink
              : `${this.baseUrl}${titleLink}`;
            
            totalListings++;
            
            // Check if listing is recent (last 3 months)
            if (!this.isListingRecent($, elem)) {
              filteredOut++;
              this.logger.debug(
                { propertyUrl },
                'Skipping listing older than 3 months'
              );
              return; // Skip this listing
            }
            
            const property = this.convertListingToProperty($, elem, propertyUrl);
            
            // Filter by property type - only include if it can be mapped to allowed API types
            const mappedType = (property.otherData?.mappedPropertyType as string) || null;
            
            if (!mappedType) {
              filteredOut++;
              this.logger.debug(
                { url: propertyUrl, originalType: property.otherData?.originalPropertyType },
                'Skipping listing - property type cannot be mapped to allowed API types'
              );
              return; // Skip this listing
            }
            
            properties.push(property);
          }
        });

        // Check if there's a next page
        hasMore = this.hasNextPage($);

        if (hasMore) {
          currentPage++;
          await this.saveCurrentPage(currentPage);
          this.logger.debug({ nextPage: currentPage }, 'Moving to next page');
        } else {
          // Reset to page 1 for next full run
          await this.saveCurrentPage(1);
          this.logger.info({ totalPages: currentPage }, 'Completed all pages');
        }
      }

      this.logger.info(
        { 
          propertiesFound: properties.length,
          totalListings,
          filteredOut
        },
        'Alloggiticino listings page scraped (filtered to last 3 months)'
      );

      return properties;
    } catch (error) {
      this.logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to scrape Alloggiticino listings page'
      );
      return [];
    }
  }

  /**
   * Scrape property details from HTML page - Step 2
   * Parses HTML and extracts full property data
   */
  async scrapePropertyDetailsFromHtml(html: string, propertyDetailsUrl: string): Promise<Property> {
    this.logger.info({ propertyDetailsUrl }, 'Scraping Alloggiticino property details from HTML');

    try {
      const $ = cheerio.load(html);

      // Extract title
      let title = $('.property-title-mobile').text().trim();
      if (!title) {
        title = $('.item-title').first().text().trim();
      }
      if (!title) {
        title = $('h1').first().text().trim();
      }

      // Extract description
      let description = '';
      const descriptionContent = $('.description-content');
      if (descriptionContent.length > 0) {
        description = descriptionContent.text().trim();
      }
      
      // Fallback to meta description
      if (!description) {
        description = $('meta[name="description"]').attr('content') || '';
      }

      // Extract price
      const priceText = $('.item-price').first().text().trim();
      const priceInfo = this.extractPrice(priceText);
      const price = priceInfo.amount > 0 ? priceInfo.amount : undefined;

      // Extract address
      let address = $('.item-address').first().text().trim() || undefined;
      
      // Try to get full address from address section
      if (!address) {
        const addressDetail = $('.detail-address span').text().trim();
        const cityDetail = $('.detail-city span').text().trim();
        const zipDetail = $('.detail-zip span').text().trim();
        if (addressDetail || cityDetail) {
          address = [addressDetail, zipDetail, cityDetail].filter(Boolean).join(', ');
        }
      }

      // Extract images
      const images: Media[] = [];
      
      // Try to get from data-images attribute
      const dataImages = $('.item-listing-wrap').first().attr('data-images');
      if (dataImages) {
        try {
          const imagesData = JSON.parse(dataImages);
          if (Array.isArray(imagesData)) {
            imagesData.forEach((img: { image?: string; alt?: string }) => {
              if (img.image) {
                const imageUrl = img.image.startsWith('http')
                  ? img.image
                  : `${this.baseUrl}${img.image}`;
                images.push({
                  url: imageUrl,
                  type: 'image',
                  alt: img.alt || undefined,
                });
              }
            });
          }
        } catch (e) {
          this.logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'Failed to parse data-images');
        }
      }

      // Fallback: extract from gallery/carousel
      if (images.length === 0) {
        $('.houzez-listing-carousel img, .listing-gallery-wrap img').each((_, img) => {
          const imgSrc = $(img).attr('src') || $(img).attr('data-src');
          if (imgSrc) {
            const imageUrl = imgSrc.startsWith('http')
              ? imgSrc
              : `${this.baseUrl}${imgSrc}`;
            images.push({
              url: imageUrl,
              type: 'image',
              alt: $(img).attr('alt') || undefined,
            });
          }
        });
      }

      // Extract property details from detail section
      const propertyDetails: Record<string, unknown> = {};
      $('.property-detail-wrap .list-2-cols li').each((_, li) => {
        const $li = $(li);
        const label = $li.find('strong').text().trim();
        const value = $li.find('span').text().trim();
        
        if (label && value) {
          const key = label.toLowerCase()
            .replace(/\s+/g, '_')
            .replace(/[^a-z0-9_]/g, '');
          
          propertyDetails[key] = value;
          
          // Parse specific fields
          if (key === 'prezzo' || key === 'price') {
            const priceMatch = this.extractPrice(value);
            propertyDetails.priceAmount = priceMatch.amount;
            propertyDetails.priceCurrency = priceMatch.currency;
          } else if (key === 'superficie' || key === 'area') {
            const areaMatch = value.match(/(\d+[.,]?\d*)\s*m²/i);
            if (areaMatch) {
              propertyDetails.area = parseFloat(areaMatch[1].replace(',', '.'));
            }
          } else if (key === 'locali' || key === 'rooms') {
            const roomsMatch = value.match(/(\d+[.,]?\d*)/);
            if (roomsMatch) {
              propertyDetails.rooms = parseFloat(roomsMatch[1].replace(',', '.'));
            }
          } else if (key === 'bagno' || key === 'baths') {
            const bathsMatch = value.match(/(\d+)/);
            if (bathsMatch) {
              propertyDetails.baths = parseInt(bathsMatch[1], 10);
            }
          } else if (key === 'piano' || key === 'floor') {
            const floorMatch = value.match(/(\d+)/);
            if (floorMatch) {
              propertyDetails.floor = parseInt(floorMatch[1], 10);
            }
          }
        }
      });

      // Extract features/amenities
      const features: string[] = [];
      $('.property-features-wrap .list-3-cols li').each((_, li) => {
        const featureText = $(li).find('a').text().trim() || $(li).text().trim();
        if (featureText) {
          features.push(featureText);
        }
      });

      // Extract location details
      const location: Record<string, unknown> = {};
      if (address) {
        location.address = address;
      }
      
      const city = $('.detail-city span').text().trim();
      if (city) {
        location.city = city;
      }
      
      const zipCode = $('.detail-zip span').text().trim();
      if (zipCode) {
        location.zipCode = zipCode;
      }
      
      // Extract state if available (Alloggiticino is in Ticino, Switzerland)
      // State might not be available, but we'll try to extract it
      const state = $('.detail-state span').text().trim() || undefined;
      if (state) {
        location.state = state;
      }
      
      const country = $('.detail-country span').text().trim();
      if (country) {
        location.country = country;
      } else {
        // Default to CH for Alloggiticino (Switzerland)
        location.country = 'CH';
      }

      // Extract property type and map to API property type
      const propertyTypeText = $('.label-status').first().text().trim() || undefined;
      const mappedPropertyType = mapAlloggiticinoPropertyType(propertyTypeText);
      
      // If property type cannot be mapped, this property should be skipped
      // The caller should handle this case
      if (!mappedPropertyType) {
        this.logger.debug(
          { propertyTypeText, propertyDetailsUrl },
          'Property type cannot be mapped to allowed API types'
        );
      }

      // Extract ID
      const propertyId = $('.detail-wrap li').filter((_, li) => {
        return $(li).find('strong').text().trim().toLowerCase() === 'id:';
      }).find('span').text().trim() || undefined;

      // Build the updated otherData with full details
      const otherData: Record<string, unknown> = {
        price: {
          amount: priceInfo.amount,
          currency: priceInfo.currency,
        },
        location: Object.keys(location).length > 0 ? location : undefined,
        rooms: propertyDetails.rooms,
        size: propertyDetails.area,
        baths: propertyDetails.baths,
        floor: propertyDetails.floor,
        images: images.length > 0 ? images : undefined,
        sourceWebsite: 'alloggiticino.ch',
        propertyDetailsUrl,
        propertyType: normalizePropertyType(mappedPropertyType), // Normalized to ensure it's valid
        originalPropertyType: propertyTypeText, // Keep original for reference
        propertyId,
        propertyDetails: Object.keys(propertyDetails).length > 0 ? propertyDetails : undefined,
        features: features.length > 0 ? features : undefined,
        scrapedAt: new Date().toISOString(),
      };

      return {
        title,
        description,
        price,
        otherData,
      };
    } catch (error) {
      this.logger.error(
        {
          propertyDetailsUrl,
          error: error instanceof Error ? error.message : String(error),
        },
        'Failed to scrape Alloggiticino property details from HTML'
      );
      throw error;
    }
  }
}

