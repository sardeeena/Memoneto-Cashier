'use client';

export class ApiClient {
  private token: string | null = null;

  setToken(token: string | null) {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers || {});
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(path, { ...options, headers });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      if (contentType.includes('application/json')) {
        const data = (await res.json()) as { error?: string };
        if (data.error) msg = data.error;
      } else {
        msg = await res.text();
      }
      throw new Error(msg);
    }

    if (contentType.includes('application/json')) {
      return (await res.json()) as T;
    }
    return (await res.text()) as unknown as T;
  }
}

export const apiClient = new ApiClient();
