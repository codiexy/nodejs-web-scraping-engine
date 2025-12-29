/**
 * Allowed property types based on API endpoint requirements
 * These are the only property types accepted by the external API
 */
export const ALLOWED_API_PROPERTY_TYPES = [
  'apartment',
  'house',
  'condo',
  'townhouse',
  'studio',
  'loft',
] as const;

export type AllowedPropertyType = typeof ALLOWED_API_PROPERTY_TYPES[number];

/**
 * Map Flatfox object_category to API propertyType
 */
export function mapFlatfoxCategoryToPropertyType(
  objectCategory?: string
): AllowedPropertyType | null {
  if (!objectCategory) {
    return null;
  }

  const category = objectCategory.toUpperCase();
  
  // Only process allowed categories
  const allowedCategories = ['APARTMENT', 'HOUSE', 'SHARED'];
  if (!allowedCategories.includes(category)) {
    return null;
  }

  // Map to API property types
  switch (category) {
    case 'APARTMENT':
      return 'apartment';
    case 'HOUSE':
      return 'house';
    case 'SHARED':
      return 'studio'; // Room in a shared flat
    default:
      return null;
  }
}

/**
 * Map Alloggiticino property type (Italian) to API propertyType
 */
export function mapAlloggiticinoPropertyType(
  propertyTypeText?: string
): AllowedPropertyType | null {
  if (!propertyTypeText) {
    return null;
  }

  const normalized = propertyTypeText.toLowerCase().trim();

  // Map Italian property types to API types
  // Appartamento, Bilocale, Trilocale, Quadrilocale, etc. → apartment
  if (
    normalized.includes('appartamento') ||
    normalized.includes('bilocale') ||
    normalized.includes('trilocale') ||
    normalized.includes('quadrilocale') ||
    normalized.includes('pentolocale') ||
    normalized.includes('appartamento')
  ) {
    return 'apartment';
  }

  // Casa, Villa, Chalet → house
  if (
    normalized.includes('casa') ||
    normalized.includes('villa') ||
    normalized.includes('chalet') ||
    normalized.includes('villetta')
  ) {
    return 'house';
  }

  // Monolocale, Studio → studio
  if (normalized.includes('monolocale') || normalized.includes('studio')) {
    return 'studio';
  }

  // If we can't map it, return null (will be filtered out)
  return null;
}

/**
 * Check if a property type is allowed by the API
 */
export function isAllowedPropertyType(propertyType: string): boolean {
  return ALLOWED_API_PROPERTY_TYPES.includes(
    propertyType.toLowerCase() as AllowedPropertyType
  );
}

/**
 * Normalize property type to ensure it's one of the allowed types
 * Returns 'apartment' as default if not valid
 */
export function normalizePropertyType(
  propertyType?: string | null
): AllowedPropertyType {
  if (!propertyType) {
    return 'apartment';
  }

  const normalized = propertyType.toLowerCase().trim();
  
  if (isAllowedPropertyType(normalized)) {
    return normalized as AllowedPropertyType;
  }

  // Default fallback
  return 'apartment';
}

