/**
 * Utility functions for date filtering
 */

/**
 * Check if a date is within the last N months
 * @param date - The date to check
 * @param months - Number of months to look back (default: 3)
 * @returns true if the date is within the last N months, false otherwise
 */
export function isWithinLastMonths(date: Date | string | null | undefined, months: number = 3): boolean {
  if (!date) {
    return false;
  }

  try {
    const dateObj = typeof date === 'string' ? new Date(date) : date;
    
    // Check if date is valid
    if (isNaN(dateObj.getTime())) {
      return false;
    }

    const cutoffDate = new Date();
    cutoffDate.setMonth(cutoffDate.getMonth() - months);

    return dateObj >= cutoffDate;
  } catch (error) {
    return false;
  }
}

/**
 * Get the cutoff date for filtering (N months ago)
 * @param months - Number of months to look back (default: 3)
 * @returns The cutoff date
 */
export function getCutoffDate(months: number = 3): Date {
  const cutoffDate = new Date();
  cutoffDate.setMonth(cutoffDate.getMonth() - months);
  return cutoffDate;
}

