// Legacy interfaces for backward compatibility during migration
export interface Price {
  amount: number;
  currency: string;
}

export interface Location {
  address?: string;
  city?: string;
  zipCode?: string;
  country?: string;
  coordinates?: {
    lat: number;
    lng: number;
  };
}

export interface Media {
  url: string;
  type: 'image' | 'video';
  alt?: string;
}

// New Property interface matching the revised schema
// otherData is a JSON object containing all pricing and additional extracted data
// It should include: price, location, rooms, size, images, sourceWebsite, sourceUrl, etc.
export interface Property {
  id?: number;
  title: string;
  description?: string;
  price?: number; // Quick access price field
  otherData: Record<string, unknown>; // JSON - includes all pricing and additional extracted data
  status?: string;
  createdAt?: Date;
  updatedAt?: Date;
  
  // Helper method to extract property details URL from otherData
  getPropertyDetailsUrl?(): string | undefined;
}


