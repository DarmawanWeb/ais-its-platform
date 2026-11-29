/**
 * Minimal HTTP client of the gateway: JSON in and out, RFC 9457 problem
 * details, bearer tokens or API keys, the refresh cookie, and a bounded retry
 * of the gateway's per-IP rate limit on anonymous auth endpoints (429 with
 * Retry-After).
 */
import { config, ORIGIN } from './config.js';

export interface ApiResponse<T = any> {
  readonly status: number;
  readonly headers: Headers;
  readonly body: T;
  readonly text: string;
  /** `aisits_rt` value set by this response (refresh cookie), if any. */
  readonly refreshCookie: string | undefined;
  readonly method: string;
  readonly url: string;
}

export interface RequestOptions {
  readonly body?: unknown;
  readonly query?: Record<
    string,
    string | number | boolean | readonly (string | number)[] | undefined
  >;
  readonly headers?: Record<string, string>;
  /** Raw body (sent as is); `body` is ignored then. */
  readonly raw?: string;
}

function queryString(query: RequestOptions['query']): string {
  if (query === undefined) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

function refreshCookieOf(headers: Headers): string | undefined {
  for (const cookie of headers.getSetCookie()) {
    const match = /^aisits_rt=([^;]*)/.exec(cookie);
    if (match) return match[1];
  }
  return undefined;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One request through the gateway (absolute URLs are used as they are). */
export async function request<T = any>(
  method: string,
  path: string,
  options: RequestOptions & {
    readonly token?: string;
    readonly apiKey?: string;
    readonly cookie?: string;
  } = {},
): Promise<ApiResponse<T>> {
  const url =
    (path.startsWith('http') ? path : `${config.baseUrl}${path}`) +
    queryString(options.query);
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...options.headers,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.apiKey) headers['x-api-key'] = options.apiKey;
  if (options.cookie !== undefined)
    headers.cookie = `aisits_rt=${options.cookie}`;
  let body: string | undefined = options.raw;
  if (body === undefined && options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['content-type'] ??= 'application/json';
  }
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method,
      headers,
      body,
      redirect: 'manual',
    });
    const text = await response.text();
    // The gateway limits anonymous credential endpoints per IP (infra/traefik):
    // wait as told, a few times, instead of failing a step on a busy minute.
    if (
      response.status === 429 &&
      attempt < 4 &&
      /\/api\/v2\/auth\//.test(url)
    ) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '5');
      await sleep(Math.min(Math.max(retryAfter, 1), 30) * 1000);
      continue;
    }
    let parsed: unknown = text;
    const type = response.headers.get('content-type') ?? '';
    if (text !== '' && /json/.test(type)) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return {
      status: response.status,
      headers: response.headers,
      body: parsed as T,
      text,
      refreshCookie: refreshCookieOf(response.headers),
      method,
      url,
    };
  }
}

/** Describes a response for assertion messages (method, URL, status, body). */
export function describe(response: ApiResponse): string {
  return `${response.method} ${response.url} → ${response.status} ${response.text.slice(0, 600)}`;
}

/** Throws with the response when its status is not the expected one. */
export function expectStatus<T>(
  response: ApiResponse<T>,
  ...expected: number[]
): ApiResponse<T> {
  if (!expected.includes(response.status)) {
    throw new Error(`expected ${expected.join('/')}: ${describe(response)}`);
  }
  return response;
}

/** A principal: a user's access token or an API key. */
export class Client {
  constructor(
    readonly name: string,
    private credential: { token?: string; apiKey?: string },
  ) {}

  get token(): string | undefined {
    return this.credential.token;
  }

  setToken(token: string): void {
    this.credential = { ...this.credential, token };
  }

  request<T = any>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    return request<T>(method, path, { ...options, ...this.credential });
  }

  get<T = any>(
    path: string,
    query?: RequestOptions['query'],
  ): Promise<ApiResponse<T>> {
    return this.request<T>('GET', path, query === undefined ? {} : { query });
  }

  post<T = any>(
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>(
      'POST',
      path,
      body === undefined ? options : { ...options, body },
    );
  }

  put<T = any>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', path, body === undefined ? {} : { body });
  }

  patch<T = any>(
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>(
      'PATCH',
      path,
      body === undefined ? options : { ...options, body },
    );
  }

  delete<T = any>(
    path: string,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', path, options);
  }

  /** GET that must answer 200; returns the body. */
  async ok<T = any>(path: string, query?: RequestOptions['query']): Promise<T> {
    return expectStatus(await this.get<T>(path, query), 200).body;
  }
}

export interface LoginResult {
  readonly accessToken: string;
  readonly refreshCookie: string;
  readonly body: any;
}

/** Password login (MFA off): access token and refresh cookie. */
export async function login(
  email: string,
  password: string,
): Promise<LoginResult> {
  const response = expectStatus(
    await request('POST', '/api/v2/auth/login', { body: { email, password } }),
    200,
  );
  const body = response.body as { accessToken?: string };
  if (!body.accessToken)
    throw new Error(`login of ${email} asked for MFA: ${response.text}`);
  if (!response.refreshCookie)
    throw new Error(`login of ${email} set no refresh cookie`);
  return {
    accessToken: body.accessToken,
    refreshCookie: response.refreshCookie,
    body,
  };
}

/** Refresh with the cookie (auth checks the Origin header). */
export function refresh(
  cookie: string,
  origin: string = ORIGIN,
): Promise<ApiResponse> {
  return request('POST', '/api/v2/auth/refresh', {
    cookie,
    headers: { origin },
  });
}

/** Logout with the cookie. */
export function logout(
  cookie: string,
  origin: string = ORIGIN,
): Promise<ApiResponse> {
  return request('POST', '/api/v2/auth/logout', {
    cookie,
    headers: { origin },
  });
}
