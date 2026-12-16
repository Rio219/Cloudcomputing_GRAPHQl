import {
  buildConnection,
  decodeCursor,
  DEFAULT_PAGE_LIMIT,
  encodeCursor,
  InvalidCursorError,
  MAX_PAGE_LIMIT,
  normalizeLimit,
} from '../../src/lib/pagination';

describe('pagination utilities', () => {
  describe('encodeCursor / decodeCursor', () => {
    it('round-trips a DynamoDB LastEvaluatedKey object', () => {
      const key = {
        PK: 'POST#post-0042',
        SK: 'META',
        GSI1PK: 'POSTS',
        GSI1SK: '2026-12-01T01:42:00.000Z',
      };

      const cursor = encodeCursor(key);
      expect(typeof cursor).toBe('string');
      expect(cursor.length).toBeGreaterThan(0);
      expect(decodeCursor(cursor)).toEqual(key);
    });

    it('accepts standard Base64 cursors with padding as well as Base64URL', () => {
      const key = { PK: 'POST#1', SK: 'COMMENT#2026-12-01T00:00:00Z#c1' };
      const standardBase64 = Buffer.from(JSON.stringify(key), 'utf8').toString('base64');

      expect(decodeCursor(standardBase64)).toEqual(key);
    });

    it('throws InvalidCursorError on empty or invalid key objects when encoding', () => {
      expect(() => encodeCursor({})).toThrow(InvalidCursorError);
      expect(() => encodeCursor(null as unknown as Record<string, unknown>)).toThrow(
        InvalidCursorError
      );
      expect(() => encodeCursor([] as unknown as Record<string, unknown>)).toThrow(
        InvalidCursorError
      );
    });

    it('throws InvalidCursorError on malformed, empty, or non-object cursors when decoding', () => {
      expect(() => decodeCursor('')).toThrow(InvalidCursorError);
      expect(() => decodeCursor('   ')).toThrow(InvalidCursorError);
      expect(() => decodeCursor('not-valid-json!!!')).toThrow(InvalidCursorError);

      const arrayCursor = Buffer.from(JSON.stringify([1, 2, 3]), 'utf8').toString('base64');
      expect(() => decodeCursor(arrayCursor)).toThrow(InvalidCursorError);

      const primitiveCursor = Buffer.from(JSON.stringify('hello'), 'utf8').toString('base64');
      expect(() => decodeCursor(primitiveCursor)).toThrow(InvalidCursorError);

      const emptyObjCursor = Buffer.from(JSON.stringify({}), 'utf8').toString('base64');
      expect(() => decodeCursor(emptyObjCursor)).toThrow(InvalidCursorError);
    });
  });

  describe('normalizeLimit', () => {
    it('returns default limit when input is missing, zero, negative, or NaN', () => {
      expect(normalizeLimit(undefined)).toBe(DEFAULT_PAGE_LIMIT);
      expect(normalizeLimit(null)).toBe(DEFAULT_PAGE_LIMIT);
      expect(normalizeLimit('')).toBe(DEFAULT_PAGE_LIMIT);
      expect(normalizeLimit(0)).toBe(DEFAULT_PAGE_LIMIT);
      expect(normalizeLimit(-5)).toBe(DEFAULT_PAGE_LIMIT);
      expect(normalizeLimit(Number.NaN)).toBe(DEFAULT_PAGE_LIMIT);
      expect(normalizeLimit('abc')).toBe(DEFAULT_PAGE_LIMIT);
    });

    it('clamps limit to maxLimit and floors decimals', () => {
      expect(normalizeLimit(10)).toBe(10);
      expect(normalizeLimit('25')).toBe(25);
      expect(normalizeLimit(12.9)).toBe(12);
      expect(normalizeLimit(500)).toBe(MAX_PAGE_LIMIT);
      expect(normalizeLimit(50, 10, 30)).toBe(30);
    });
  });

  describe('buildConnection', () => {
    interface Item {
      id: string;
    }

    it('builds an empty connection when items array is empty', () => {
      const conn = buildConnection<Item>([], (item) => ({ PK: item.id }));
      expect(conn).toEqual({
        edges: [],
        pageInfo: {
          hasNextPage: false,
          endCursor: null,
        },
      });
    });

    it('sets hasNextPage=true and encodes LastEvaluatedKey as endCursor when present', () => {
      const items: Item[] = [{ id: 'p1' }, { id: 'p2' }];
      const lastKey = { PK: 'POST#p2', SK: 'META', GSI1PK: 'POSTS', GSI1SK: '2026-12-01' };

      const conn = buildConnection(items, (item) => ({ PK: `POST#${item.id}` }), lastKey);

      expect(conn.edges).toHaveLength(2);
      expect(conn.edges[0].node).toEqual({ id: 'p1' });
      expect(decodeCursor(conn.edges[0].cursor)).toEqual({ PK: 'POST#p1' });
      expect(conn.pageInfo.hasNextPage).toBe(true);
      expect(decodeCursor(conn.pageInfo.endCursor as string)).toEqual(lastKey);
    });

    it('sets hasNextPage=false and uses last edge cursor when LastEvaluatedKey is absent', () => {
      const items: Item[] = [{ id: 'p1' }, { id: 'p2' }];
      const conn = buildConnection(items, (item) => ({ PK: `POST#${item.id}` }));

      expect(conn.pageInfo.hasNextPage).toBe(false);
      expect(conn.pageInfo.endCursor).toBe(conn.edges[1].cursor);
    });
  });
});
