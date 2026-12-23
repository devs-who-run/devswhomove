import { Injectable, inject } from '@angular/core';
import { API_URL, FETCH } from './config.ts';
import { Session } from './session.ts';

/** A failed API call, with the Worker's own message and the HTTP status. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * The Worker API, as the web app's `request()` is, with the bearer session instead of a cookie.
 * A 401 while signed in clears the session, so the app falls back to signed-out screens.
 */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly fetcher = inject(FETCH);
  private readonly base = inject(API_URL);
  private readonly session = inject(Session);

  /** The absolute URL for an API path, for images such as `/api/activities/:id/photo`. */
  url(path: string): string {
    return `${this.base}${path}`;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(this.url(path));
    for (const [key, value] of Object.entries(options.query ?? {}))
      if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = this.session.token();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    let response: Response;
    try {
      response = await this.fetcher(url.toString(), {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      throw new ApiError('Could not reach DevsWhoMove. Check your connection.', 0);
    }
    // Only the session that sent this request may be cleared: a slow 401 for an old token must
    // not sign out the account that has signed in since.
    if (response.status === 401 && token && this.session.token() === token) this.session.clear();
    if (response.status === 204) return undefined as T;
    const result = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok)
      throw new ApiError(result.error || 'The request failed. Please try again.', response.status);
    return result;
  }

  get<T>(path: string, query?: RequestOptions['query']): Promise<T> {
    return this.request<T>(path, { query });
  }
  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>(path, { method: 'POST', body });
  }
  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PATCH', body });
  }
  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: 'PUT', body });
  }
  delete<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'DELETE', body });
  }

  /**
   * PUT a local file's bytes as the request body, as `PUT /api/activities/:id/photo` takes a photo.
   * `fileUri` is what a picker returns (`file://...`), read through the same fetch. A file over
   * `maxBytes` is refused before anything is sent: a picker does not always report a size.
   */
  async putFile<T>(
    path: string,
    fileUri: string,
    contentType: string,
    maxBytes = Infinity,
  ): Promise<T> {
    let bytes: Blob;
    try {
      bytes = await (await this.fetcher(fileUri)).blob();
    } catch {
      throw new ApiError('Could not read that photo. Please pick it again.', 0);
    }
    if (bytes.size > maxBytes)
      throw new ApiError(
        `That photo is over ${Math.round(maxBytes / (1024 * 1024))} MB. Choose a smaller one.`,
        413,
      );
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': contentType,
    };
    const token = this.session.token();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    let response: Response;
    try {
      response = await this.fetcher(this.url(path), { method: 'PUT', headers, body: bytes });
    } catch {
      throw new ApiError('Could not reach DevsWhoMove. Check your connection.', 0);
    }
    if (response.status === 401 && token && this.session.token() === token) this.session.clear();
    const result = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok)
      throw new ApiError(result.error || 'The upload failed. Please try again.', response.status);
    return result;
  }
}

/** A message to show for any thrown value. */
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.';
