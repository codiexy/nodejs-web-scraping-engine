import type { IOptionsRepository } from '../../domain/interfaces/IOptionsRepository.js';
import type { Logger } from 'pino';

/**
 * Options Service
 * 
 * Provides a simple interface for managing application options/key-value pairs.
 * Automatically handles default values when options don't exist.
 */
export class OptionsService {
    constructor(
        private readonly optionsRepository: IOptionsRepository,
        private readonly logger: Logger
    ) { }

    /**
     * Get option value by key
     * If the option doesn't exist, creates it with the default value and returns it
     * 
     * @param key - The option key
     * @param defaultValue - Default value to use if option doesn't exist (will be created in DB)
     * @returns The option value (or default if not found, which is then created)
     */
    async get(key: string, defaultValue: string): Promise<string> {
        try {
            const option = await this.optionsRepository.findByKey(key);

            if (option) {
                this.logger.debug({ key, value: option.value }, 'Option retrieved');
                return option.value;
            }

            // Option doesn't exist in DB, create it with default value
            this.logger.debug(
                { key, defaultValue },
                'Option not found in database, creating with default value'
            );
            
            try {
                await this.optionsRepository.upsert(key, defaultValue, 'active');
                this.logger.debug(
                    { key, defaultValue },
                    'Option created successfully with default value'
                );
            } catch (createError) {
                this.logger.error(
                    {
                        error: createError instanceof Error ? createError.message : String(createError),
                        errorStack: createError instanceof Error ? createError.stack : undefined,
                        key,
                        defaultValue,
                    },
                    'Failed to create option with default value'
                );
                // Still return default value even if creation fails
            }

            return defaultValue;
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    key,
                    defaultValue,
                },
                'Failed to get option, attempting to create with default value'
            );
            
            // Try to create the option even if there was an error finding it
            try {
                await this.optionsRepository.upsert(key, defaultValue, 'active');
                this.logger.debug(
                    { key, defaultValue },
                    'Option created with default value after error'
                );
            } catch (createError) {
                this.logger.error(
                    {
                        error: createError instanceof Error ? createError.message : String(createError),
                        errorStack: createError instanceof Error ? createError.stack : undefined,
                        key,
                        defaultValue,
                    },
                    'Failed to create option with default value after error'
                );
            }
            
            // Return default value even on error
            return defaultValue;
        }
    }

    /**
     * Get option value as number
     * If the option doesn't exist, sets and returns the default value
     * 
     * @param key - The option key
     * @param defaultValue - Default numeric value to use if option doesn't exist
     * @returns The option value as number (or default if not found)
     */
    async getNumber(key: string, defaultValue: number): Promise<number> {
        try {
            const value = await this.get(key, defaultValue.toString());
            const numValue = parseInt(value, 10);

            if (isNaN(numValue)) {
                this.logger.warn(
                    { key, value, defaultValue },
                    'Option value is not a valid number, using default'
                );
                await this.set(key, defaultValue.toString());
                return defaultValue;
            }

            return numValue;
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    key,
                    defaultValue,
                },
                'Failed to get number option, returning default value'
            );
            return defaultValue;
        }
    }

    /**
     * Get option value as boolean
     * If the option doesn't exist, sets and returns the default value
     * 
     * @param key - The option key
     * @param defaultValue - Default boolean value to use if option doesn't exist
     * @returns The option value as boolean (or default if not found)
     */
    async getBoolean(key: string, defaultValue: boolean): Promise<boolean> {
        try {
            const value = await this.get(key, defaultValue.toString());
            return value === 'true' || value === '1';
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    key,
                    defaultValue,
                },
                'Failed to get boolean option, returning default value'
            );
            return defaultValue;
        }
    }

    /**
     * Set option value by key
     * Creates the option if it doesn't exist, updates if it does
     * 
     * @param key - The option key
     * @param value - The value to set
     * @param status - Optional status (default: 'active')
     * @returns The created/updated option
     */
    async set(
        key: string,
        value: string,
        status: string | null = 'active'
    ): Promise<void> {
        try {
            await this.optionsRepository.upsert(key, value, status);
            this.logger.debug({ key, value, status }, 'Option set successfully');
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    key,
                    value,
                    status,
                },
                'Failed to set option'
            );
            throw error;
        }
    }

    /**
     * Set option value as number
     * 
     * @param key - The option key
     * @param value - The numeric value to set
     * @param status - Optional status (default: 'active')
     */
    async setNumber(
        key: string,
        value: number,
        status: string | null = 'active'
    ): Promise<void> {
        await this.set(key, value.toString(), status);
    }

    /**
     * Set option value as boolean
     * 
     * @param key - The option key
     * @param value - The boolean value to set
     * @param status - Optional status (default: 'active')
     */
    async setBoolean(
        key: string,
        value: boolean,
        status: string | null = 'active'
    ): Promise<void> {
        await this.set(key, value.toString(), status);
    }

    /**
     * Delete option by key
     * 
     * @param key - The option key to delete
     */
    async delete(key: string): Promise<void> {
        try {
            await this.optionsRepository.delete(key);
            this.logger.debug({ key }, 'Option deleted successfully');
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    key,
                },
                'Failed to delete option'
            );
            throw error;
        }
    }

    /**
     * Check if an option exists
     * 
     * @param key - The option key to check
     * @returns True if option exists, false otherwise
     */
    async exists(key: string): Promise<boolean> {
        try {
            const option = await this.optionsRepository.findByKey(key);
            return option !== null;
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    key,
                },
                'Failed to check if option exists'
            );
            return false;
        }
    }

    /**
     * Get all options with a specific status
     * 
     * @param status - The status to filter by
     * @returns Array of options with the specified status
     */
    async getByStatus(status: string): Promise<Array<{ key: string; value: string }>> {
        try {
            const options = await this.optionsRepository.findByStatus(status);
            return options.map((option) => ({
                key: option.key,
                value: option.value,
            }));
        } catch (error) {
            this.logger.error(
                {
                    error: error instanceof Error ? error.message : String(error),
                    status,
                },
                'Failed to get options by status'
            );
            throw error;
        }
    }
}

