import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import {
  BlogRepository,
  commentItemKeys,
  GSI1_INDEX_NAME,
  MAX_BATCH_GET_KEYS,
  postItemKeys,
  userItemKeys,
} from '../../src/db/repo';
import { decodeCursor, encodeCursor } from '../../src/lib/pagination';

function createMockClient() {
  const send = jest.fn();
  return {
    client: { send } as unknown as DynamoDBDocumentClient,
    send,
  };
}

describe('BlogRepository', () => {
  const TABLE_NAME = 'blog-table-test';

  describe('Users', () => {
    it('getUserById returns mapped User when item exists and null otherwise', async () => {
      const { client, send } = createMockClient();
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      send.mockResolvedValueOnce({
        Item: {
          ...userItemKeys('u1', 'alice@example.com'),
          entityType: 'USER',
          id: 'u1',
          email: 'alice@example.com',
          name: 'Alice',
          bio: 'Serverless dev',
          role: 'ADMIN',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      });

      const user = await repo.getUserById('u1');
      expect(user).toEqual({
        id: 'u1',
        email: 'alice@example.com',
        name: 'Alice',
        bio: 'Serverless dev',
        role: 'ADMIN',
        createdAt: '2026-12-01T00:00:00.000Z',
      });

      const cmd = send.mock.calls[0][0] as GetCommand;
      expect(cmd).toBeInstanceOf(GetCommand);
      expect(cmd.input).toEqual({
        TableName: TABLE_NAME,
        Key: { PK: 'USER#u1', SK: 'PROFILE' },
      });

      send.mockResolvedValueOnce({ Item: undefined });
      expect(await repo.getUserById('missing')).toBeNull();
    });

    it('createUser writes single-table keys with lowercased email', async () => {
      const { client, send } = createMockClient();
      send.mockResolvedValueOnce({});
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      const created = await repo.createUser({
        id: 'u-42',
        email: 'Bob@Example.COM',
        name: 'Bob',
        createdAt: '2026-12-02T10:00:00.000Z',
      });

      expect(created).toEqual({
        id: 'u-42',
        email: 'bob@example.com',
        name: 'Bob',
        role: 'USER',
        createdAt: '2026-12-02T10:00:00.000Z',
      });

      const cmd = send.mock.calls[0][0] as PutCommand;
      expect(cmd).toBeInstanceOf(PutCommand);
      expect(cmd.input.Item).toMatchObject({
        PK: 'USER#u-42',
        SK: 'PROFILE',
        GSI1PK: 'EMAIL#bob@example.com',
        GSI1SK: 'USER',
        entityType: 'USER',
      });
    });

    it('batchGetUsers returns empty map without calling DynamoDB when ids are empty', async () => {
      const { client, send } = createMockClient();
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      const map = await repo.batchGetUsers([]);
      expect(map.size).toBe(0);
      expect(send).not.toHaveBeenCalled();
    });

    it('batchGetUsers deduplicates IDs and splits > 100 keys into chunks of <= 100', async () => {
      const { client, send } = createMockClient();
      const calls: string[] = [];
      const repo = new BlogRepository({
        client,
        tableName: TABLE_NAME,
        onDynamoCall: (op) => calls.push(op),
      });

      // 235 unique IDs + 10 duplicates -> should issue 3 BatchGetCommand calls (100, 100, 35)
      const uniqueIds = Array.from({ length: 235 }, (_, i) => `user-${i + 1}`);
      const idsWithDupes = [...uniqueIds, ...uniqueIds.slice(0, 10), ''];

      send.mockImplementation(async (command: BatchGetCommand) => {
        const reqKeys = command.input.RequestItems?.[TABLE_NAME]?.Keys ?? [];
        const items = reqKeys.map((key) => {
          const id = String(key.PK).replace('USER#', '');
          return {
            PK: key.PK,
            SK: 'PROFILE',
            id,
            email: `${id}@example.com`,
            name: `Name ${id}`,
            role: 'USER',
            createdAt: '2026-12-01T00:00:00.000Z',
          };
        });
        return { Responses: { [TABLE_NAME]: items } };
      });

      const usersMap = await repo.batchGetUsers(idsWithDupes);

      expect(usersMap.size).toBe(235);
      expect(send).toHaveBeenCalledTimes(3);
      expect(calls).toEqual(['BatchGetItem:Users', 'BatchGetItem:Users', 'BatchGetItem:Users']);

      const batchSizes = send.mock.calls.map(
        (call) => (call[0] as BatchGetCommand).input.RequestItems?.[TABLE_NAME]?.Keys?.length
      );
      expect(batchSizes).toEqual([MAX_BATCH_GET_KEYS, MAX_BATCH_GET_KEYS, 35]);
      expect(usersMap.get('user-235')?.name).toBe('Name user-235');
    });

    it('batchGetUsers retries UnprocessedKeys until all keys are fetched', async () => {
      const { client, send } = createMockClient();
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      send
        .mockResolvedValueOnce({
          Responses: {
            [TABLE_NAME]: [
              {
                PK: 'USER#u1',
                SK: 'PROFILE',
                id: 'u1',
                email: 'u1@example.com',
                name: 'U1',
                role: 'USER',
                createdAt: '2026-12-01T00:00:00.000Z',
              },
            ],
          },
          UnprocessedKeys: {
            [TABLE_NAME]: {
              Keys: [{ PK: 'USER#u2', SK: 'PROFILE' }],
            },
          },
        })
        .mockResolvedValueOnce({
          Responses: {
            [TABLE_NAME]: [
              {
                PK: 'USER#u2',
                SK: 'PROFILE',
                id: 'u2',
                email: 'u2@example.com',
                name: 'U2',
                role: 'USER',
                createdAt: '2026-12-01T00:00:00.000Z',
              },
            ],
          },
        });

      const usersMap = await repo.batchGetUsers(['u1', 'u2']);
      expect(send).toHaveBeenCalledTimes(2);
      expect(usersMap.size).toBe(2);
      expect(usersMap.get('u2')?.email).toBe('u2@example.com');
    });
  });

  describe('Posts', () => {
    it('listPosts queries GSI1 newest-first with decoded ExclusiveStartKey and returns Relay connection', async () => {
      const { client, send } = createMockClient();
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      const startKey = postItemKeys('post-0010', '2026-12-01T01:10:00.000Z');
      const nextKey = postItemKeys('post-0008', '2026-12-01T01:08:00.000Z');
      const inputCursor = encodeCursor(startKey);

      send.mockResolvedValueOnce({
        Items: [
          {
            ...postItemKeys('post-0009', '2026-12-01T01:09:00.000Z'),
            id: 'post-0009',
            title: 'Post 9',
            content: 'Body 9',
            authorId: 'user-001',
            tags: ['graphql'],
            published: true,
            createdAt: '2026-12-01T01:09:00.000Z',
            updatedAt: '2026-12-01T01:09:00.000Z',
          },
          {
            ...nextKey,
            id: 'post-0008',
            title: 'Post 8',
            content: 'Body 8',
            authorId: 'user-002',
            tags: ['aws'],
            published: true,
            createdAt: '2026-12-01T01:08:00.000Z',
            updatedAt: '2026-12-01T01:08:00.000Z',
          },
        ],
        LastEvaluatedKey: nextKey,
      });

      const conn = await repo.listPosts({ limit: 2, cursor: inputCursor });

      const cmd = send.mock.calls[0][0] as QueryCommand;
      expect(cmd).toBeInstanceOf(QueryCommand);
      expect(cmd.input).toMatchObject({
        TableName: TABLE_NAME,
        IndexName: GSI1_INDEX_NAME,
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'POSTS' },
        ScanIndexForward: false,
        Limit: 2,
        ExclusiveStartKey: startKey,
      });

      expect(conn.edges).toHaveLength(2);
      expect(conn.edges[0].node.id).toBe('post-0009');
      expect(conn.pageInfo.hasNextPage).toBe(true);
      expect(decodeCursor(conn.pageInfo.endCursor as string)).toEqual(nextKey);
    });

    it('createPost, updatePost, and deletePost execute expected DynamoDB commands', async () => {
      const { client, send } = createMockClient();
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      // createPost
      send.mockResolvedValueOnce({});
      const created = await repo.createPost({
        id: 'p-1',
        title: 'Hello',
        content: 'World',
        authorId: 'u-1',
        tags: ['aws'],
        createdAt: '2026-12-01T00:00:00.000Z',
      });
      expect(created.id).toBe('p-1');
      expect(send.mock.calls[0][0]).toBeInstanceOf(PutCommand);

      // updatePost success
      send.mockResolvedValueOnce({
        Attributes: {
          ...postItemKeys('p-1', '2026-12-01T00:00:00.000Z'),
          id: 'p-1',
          title: 'Updated',
          content: 'World',
          authorId: 'u-1',
          tags: ['aws', 'graphql'],
          published: true,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-02T00:00:00.000Z',
        },
      });
      const updated = await repo.updatePost('p-1', { title: 'Updated', tags: ['aws', 'graphql'] });
      expect(updated?.title).toBe('Updated');
      expect(send.mock.calls[1][0]).toBeInstanceOf(UpdateCommand);

      // updatePost missing item -> returns null
      const condErr = Object.assign(new Error('not found'), {
        name: 'ConditionalCheckFailedException',
      });
      send.mockRejectedValueOnce(condErr);
      expect(await repo.updatePost('missing', { title: 'X' })).toBeNull();

      // deletePost success -> true
      send.mockResolvedValueOnce({});
      expect(await repo.deletePost('p-1')).toBe(true);
      expect(send.mock.calls[3][0]).toBeInstanceOf(DeleteCommand);

      // deletePost missing -> false
      send.mockRejectedValueOnce(condErr);
      expect(await repo.deletePost('missing')).toBe(false);
    });
  });

  describe('Comments', () => {
    it('listCommentsByPost queries PK=POST#<postId> and begins_with(SK, COMMENT#)', async () => {
      const { client, send } = createMockClient();
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      send.mockResolvedValueOnce({
        Items: [
          {
            ...commentItemKeys('post-0001', 'user-002', '2026-12-02T00:00:10.000Z', 'c-1'),
            id: 'c-1',
            postId: 'post-0001',
            authorId: 'user-002',
            content: 'Nice post!',
            createdAt: '2026-12-02T00:00:10.000Z',
          },
        ],
      });

      const conn = await repo.listCommentsByPost('post-0001', { limit: 15 });
      const cmd = send.mock.calls[0][0] as QueryCommand;

      expect(cmd).toBeInstanceOf(QueryCommand);
      expect(cmd.input).toMatchObject({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :skPrefix)',
        ExpressionAttributeValues: {
          ':pk': 'POST#post-0001',
          ':skPrefix': 'COMMENT#',
        },
        ScanIndexForward: true,
        Limit: 15,
      });

      expect(conn.edges).toHaveLength(1);
      expect(conn.edges[0].node.content).toBe('Nice post!');
      expect(conn.pageInfo.hasNextPage).toBe(false);
    });

    it('addComment writes single-table comment record with author GSI1 keys', async () => {
      const { client, send } = createMockClient();
      send.mockResolvedValueOnce({});
      const repo = new BlogRepository({ client, tableName: TABLE_NAME });

      const comment = await repo.addComment({
        id: 'c-99',
        postId: 'post-0001',
        authorId: 'user-005',
        content: 'Awesome!',
        createdAt: '2026-12-03T12:00:00.000Z',
      });

      expect(comment.id).toBe('c-99');
      const cmd = send.mock.calls[0][0] as PutCommand;
      expect(cmd).toBeInstanceOf(PutCommand);
      expect(cmd.input.Item).toMatchObject({
        PK: 'POST#post-0001',
        SK: 'COMMENT#2026-12-03T12:00:00.000Z#c-99',
        GSI1PK: 'AUTHOR#user-005',
        GSI1SK: '2026-12-03T12:00:00.000Z',
        entityType: 'COMMENT',
      });
    });
  });
});
