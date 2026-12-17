export const API_BASE: string = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

/** An error returned by the API, using its standard `{ error: { code, message } }` envelope. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  token?: string | undefined;
  idempotencyKey?: string;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store',
  });
  const data = parseJson(await res.text());
  if (!res.ok) {
    const { code, message } = readErrorEnvelope(data);
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}

/** A user-facing message for any error thrown while talking to the API. */
export function messageOf(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof TypeError) {
    return `Cannot reach the API at ${API_BASE}. Is the server running?`;
  }
  return 'Something went wrong. Please try again.';
}

function parseJson(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readErrorEnvelope(data: unknown): { code: string; message: string } {
  if (isRecord(data) && isRecord(data.error)) {
    const { code, message } = data.error;
    if (typeof code === 'string' && typeof message === 'string') return { code, message };
  }
  return { code: 'UNKNOWN', message: 'Something went wrong. Please try again.' };
}
