export class InvalidCursorError extends Error {
  constructor(message = 'Invalid pagination cursor') {
    super(message);
    this.name = 'InvalidCursorError';
  }
}

export interface Edge<T> {
  node: T;
  cursor: string;
}

export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface Connection<T> {
  edges: Edge<T>[];
  pageInfo: PageInfo;
}

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

/**
 * Encodes a DynamoDB key object (e.g. LastEvaluatedKey) into a URL-safe Base64 cursor.
 */
export function encodeCursor(key: Record<string, unknown>): string {
  if (!key || typeof key !== 'object' || Array.isArray(key) || Object.keys(key).length === 0) {
    throw new InvalidCursorError('Cursor key must be a non-empty object');
  }
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

/**
 * Decodes a Base64 / Base64URL cursor back into a DynamoDB ExclusiveStartKey object.
 */
export function decodeCursor(cursor: string): Record<string, unknown> {
  if (typeof cursor !== 'string' || cursor.trim().length === 0) {
    throw new InvalidCursorError('Cursor must be a non-empty string');
  }

  try {
    // Support both standard Base64 (+, /, =) and Base64URL (-, _)
    const normalized = cursor.trim().replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(normalized, 'base64').toString('utf8');
    const parsed: unknown = JSON.parse(json);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InvalidCursorError('Decoded cursor is not a valid key object');
    }

    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).length === 0) {
      throw new InvalidCursorError('Decoded cursor key object is empty');
    }

    return record;
  } catch (err) {
    if (err instanceof InvalidCursorError) {
      throw err;
    }
    throw new InvalidCursorError('Malformed Base64 pagination cursor');
  }
}

/**
 * Normalizes a requested page size into [1, maxLimit].
 */
export function normalizeLimit(
  limit?: number | string | null,
  defaultLimit = DEFAULT_PAGE_LIMIT,
  maxLimit = MAX_PAGE_LIMIT
): number {
  if (limit === undefined || limit === null || limit === '') {
    return defaultLimit;
  }

  const parsed = typeof limit === 'number' ? limit : Number.parseInt(limit, 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed) || parsed < 1) {
    return defaultLimit;
  }

  return Math.min(Math.floor(parsed), maxLimit);
}

/**
 * Builds a Relay-compliant Connection<T> from query items and DynamoDB LastEvaluatedKey.
 */
export function buildConnection<T>(
  items: T[],
  getItemKey: (item: T) => Record<string, unknown>,
  lastEvaluatedKey?: Record<string, unknown>
): Connection<T> {
  const edges: Edge<T>[] = items.map((node) => ({
    node,
    cursor: encodeCursor(getItemKey(node)),
  }));

  const hasNextPage = Boolean(lastEvaluatedKey && Object.keys(lastEvaluatedKey).length > 0);
  const endCursor = hasNextPage
    ? encodeCursor(lastEvaluatedKey as Record<string, unknown>)
    : edges.length > 0
      ? edges[edges.length - 1].cursor
      : null;

  return {
    edges,
    pageInfo: {
      hasNextPage,
      endCursor,
    },
  };
}
