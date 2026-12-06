import { NextResponse } from 'next/server';

export class PayloadTooLargeError extends Error {
  readonly code = 'PAYLOAD_TOO_LARGE';
  readonly maxBytes: number;

  constructor(maxBytes: number, message?: string) {
    super(
      message ??
        `Request payload exceeds the maximum allowed limit of ${Math.round(maxBytes / 1024)} KB.`,
    );
    this.name = 'PayloadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export class BadRequestError extends Error {
  readonly code = 'INVALID_REQUEST';

  constructor(message = 'Malformed JSON request payload.') {
    super(message);
    this.name = 'BadRequestError';
  }
}

export class ResponseTooLargeError extends Error {
  readonly code = 'RESPONSE_TOO_LARGE';
  readonly maxBytes: number;

  constructor(maxBytes: number, message?: string) {
    super(
      message ??
        `Upstream provider response exceeded maximum buffered size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    );
    this.name = 'ResponseTooLargeError';
    this.maxBytes = maxBytes;
  }
}

const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_OUTBOUND_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'cookie',
  'set-cookie',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);

export function sanitizePlainJsonRecord(
  value: unknown,
  options?: {
    reservedKeys?: Iterable<string>;
    maxKeys?: number;
    maxDepth?: number;
  },
): Record<string, unknown> {
  const reserved = new Set(Array.from(options?.reservedKeys ?? [], (k) => k.toLowerCase()));
  const maxKeys = options?.maxKeys ?? 100;
  const maxDepth = options?.maxDepth ?? 6;

  const sanitizeValue = (input: unknown, depth: number): unknown => {
    if (depth > maxDepth) {
      throw new BadRequestError('JSON payload nesting exceeds maximum allowed depth.');
    }
    if (
      input === null ||
      typeof input === 'string' ||
      typeof input === 'number' ||
      typeof input === 'boolean'
    ) {
      return input;
    }
    if (Array.isArray(input)) {
      return input.slice(0, 200).map((item) => sanitizeValue(item, depth + 1));
    }
    if (typeof input === 'object') {
      const clean: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      const entries = Object.entries(input as Record<string, unknown>);
      if (entries.length > maxKeys) {
        throw new BadRequestError('JSON object exceeds maximum allowed key count.');
      }
      for (const [k, v] of entries) {
        if (DANGEROUS_OBJECT_KEYS.has(k)) continue;
        clean[k] = sanitizeValue(v, depth + 1);
      }
      return clean;
    }
    return undefined;
  };

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const out: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > maxKeys) {
    throw new BadRequestError('JSON object exceeds maximum allowed key count.');
  }

  for (const [k, v] of entries) {
    if (DANGEROUS_OBJECT_KEYS.has(k)) continue;
    if (reserved.has(k.toLowerCase())) continue;
    const cleanVal = sanitizeValue(v, 1);
    if (cleanVal !== undefined) {
      out[k] = cleanVal;
    }
  }
  return out;
}

export function isAllowedOutboundHeaderName(headerName: string): boolean {
  const trimmed = headerName.trim();
  if (!trimmed || trimmed.length > 100) return false;
  if (!/^[a-zA-Z0-9-]+$/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (DANGEROUS_OBJECT_KEYS.has(lower)) return false;
  return !FORBIDDEN_OUTBOUND_HEADERS.has(lower);
}

export function filterSafeCustomHeaders(
  headers: Record<string, unknown> | undefined | null,
): Record<string, string> {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    return {};
  }

  const clean: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.trim();
    if (!isAllowedOutboundHeaderName(key)) {
      continue;
    }
    const val = String(rawVal ?? '')
      .replace(/[\r\n\0]+/g, ' ')
      .trim()
      .slice(0, 4096);
    if (val) {
      clean[key] = val;
    }
  }
  return clean;
}

export function readSafeDotPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.').filter(Boolean);
  let cursor: unknown = obj;
  for (let idx = 0; idx < parts.length; idx += 1) {
    const part = parts[idx];
    if (DANGEROUS_OBJECT_KEYS.has(part)) return undefined;
    if (cursor === null || cursor === undefined) return undefined;

    if (part.endsWith('[]')) {
      const key = part.slice(0, -2);
      if (key && DANGEROUS_OBJECT_KEYS.has(key)) return undefined;
      const arr = key
        ? typeof cursor === 'object' && Object.hasOwn(cursor, key)
          ? (cursor as Record<string, unknown>)[key]
          : undefined
        : cursor;
      if (!Array.isArray(arr)) return undefined;
      const rest = parts.slice(idx + 1).join('.');
      return rest ? arr.slice(0, 512).map((item) => readSafeDotPath(item, rest)) : arr;
    }

    if (Array.isArray(cursor)) {
      const arrIdx = Number.parseInt(part, 10);
      if (!Number.isInteger(arrIdx) || arrIdx < 0 || arrIdx >= cursor.length) return undefined;
      cursor = cursor[arrIdx];
      continue;
    }

    if (typeof cursor !== 'object' || !Object.hasOwn(cursor, part)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

export async function readBoundedJsonBody<T extends Record<string, unknown> = Record<string, unknown>>(
  request: Request,
  maxBytes: number,
): Promise<T> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  let rawText: string;
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks: string[] = [];
    let totalBytes = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new PayloadTooLargeError(maxBytes);
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    }
    chunks.push(decoder.decode());
    rawText = chunks.join('');
  } else {
    rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  if (!rawText.trim()) {
    throw new BadRequestError('Request body must not be empty.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new BadRequestError('Malformed JSON payload.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestError('Request JSON body must be an object.');
  }

  return parsed as T;
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new ResponseTooLargeError(maxBytes);
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks: string[] = [];
    let totalBytes = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ResponseTooLargeError(maxBytes);
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  }

  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new ResponseTooLargeError(maxBytes);
  }
  return text;
}

export function assertSafeEntityId(id: string, label = 'resource ID'): string {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  if (!trimmed || trimmed.length > 128 || !/^[a-zA-Z0-9._-]+$/.test(trimmed) || trimmed.includes('..')) {
    throw new BadRequestError(`Invalid ${label} format.`);
  }
  return trimmed;
}

export function stripNullBytes(value: string): string {
  return value.includes('\0') ? value.replaceAll('\0', '') : value;
}

export function isValidSafeAvatarUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return /^\/[a-zA-Z0-9/._-]+$/.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function withSecurityResponseHeaders(response: NextResponse): NextResponse {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return response;
}
