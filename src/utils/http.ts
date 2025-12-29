import axios, { type AxiosInstance } from 'axios';
import type { Logger } from 'pino';
import { config } from '../config/index.js';

export class HttpClient {
  private client: AxiosInstance;
  private userAgentIndex = 0;

  constructor(private readonly logger: Logger) {
    this.client = axios.create({
      timeout: config.scraping.requestTimeoutMs,
      headers: {
        'User-Agent': this.getRandomUserAgent(),
      },
    });

    // Add request interceptor for logging
    this.client.interceptors.request.use((requestConfig) => {
      this.logger.debug({ url: requestConfig.url }, 'HTTP request');
      return requestConfig;
    });

    // Add response interceptor for error handling
    this.client.interceptors.response.use(
      (response) => response,
      (error) => {
        this.logger.error(
          {
            url: error.config?.url,
            status: error.response?.status,
            message: error.message,
          },
          'HTTP request failed'
        );
        throw error;
      }
    );
  }

  async get(url: string, retries = config.scraping.maxRetries): Promise<string> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        // Rotate user agent
        this.client.defaults.headers['User-Agent'] = this.getRandomUserAgent();

        // Exponential backoff
        if (attempt > 0) {
          const delay = Math.min(1000 * Math.pow(2, attempt - 1), 10000);
          await this.sleep(delay);
        }

        const response = await this.client.get(url);
        return response.data;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          { url, attempt: attempt + 1, maxRetries: retries + 1 },
          'HTTP request failed, retrying'
        );
      }
    }

    throw lastError || new Error('Request failed after retries');
  }

  private getRandomUserAgent(): string {
    const userAgents = config.scraping.userAgents;
    if (userAgents.length === 0) {
      return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
    }

    this.userAgentIndex = (this.userAgentIndex + 1) % userAgents.length;
    return userAgents[this.userAgentIndex] || userAgents[0];
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}


