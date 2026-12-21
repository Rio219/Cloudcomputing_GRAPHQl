import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { buildEmfLog, EMF_NAMESPACE, inferGraphqlOperationName } from '../../src/lib/emf';
import { createGraphqlContext, createGraphqlServer } from '../../src/graphql/handler';
import { createRestHandler } from '../../src/rest/handler';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';

describe('CloudWatch EMF Metrics & Logs', () => {
  const originalDataLoaderEnv = process.env.DATALOADER_ENABLED;

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalDataLoaderEnv === undefined) {
      delete process.env.DATALOADER_ENABLED;
    } else {
      process.env.DATALOADER_ENABLED = originalDataLoaderEnv;
    }
  });

  it('builds valid CloudWatch EMF JSON payload with BlogGraphQL/API namespace and dimensions', () => {
    const payload = buildEmfLog({
      operationName: 'ListPosts',
      apiType: 'GraphQL',
      dataLoaderEnabled: true,
      latencyMs: 42,
      dynamoDbCalls: 2,
      timestamp: 1766213000000,
    });

    expect(payload._aws.Timestamp).toBe(1766213000000);
    expect(payload._aws.CloudWatchMetrics).toHaveLength(1);
    const metricDef = payload._aws.CloudWatchMetrics[0];
    expect(metricDef.Namespace).toBe(EMF_NAMESPACE);
    expect(metricDef.Dimensions).toContainEqual(['OperationName', 'ApiType', 'DataLoaderEnabled']);
    expect(metricDef.Metrics).toEqual([
      { Name: 'LatencyMs', Unit: 'Milliseconds' },
      { Name: 'DynamoDBCalls', Unit: 'Count' },
    ]);
    expect(payload.OperationName).toBe('ListPosts');
    expect(payload.ApiType).toBe('GraphQL');
    expect(payload.DataLoaderEnabled).toBe('true');
    expect(payload.LatencyMs).toBe(42);
    expect(payload.DynamoDBCalls).toBe(2);
  });

  it('infers operation names for explicit, named, and anonymous GraphQL queries', () => {
    expect(inferGraphqlOperationName('query { posts { edges { node { id } } } }', 'GetFeed')).toBe(
      'GetFeed'
    );
    expect(
      inferGraphqlOperationName('query ListPostsWithAuthors { posts { edges { node { id } } } }')
    ).toBe('ListPostsWithAuthors');
    expect(inferGraphqlOperationName('query { posts(limit: 5) { edges { node { id } } } }')).toBe(
      'posts'
    );
    expect(
      inferGraphqlOperationName('query { # leading comment\n  posts { id } }')
    ).toBe('posts');
    expect(
      inferGraphqlOperationName('query($tag: String = "#news") { posts(tag: $tag) { id } }')
    ).toBe('posts');
    expect(inferGraphqlOperationName(undefined)).toBe('Anonymous');
  });

  it('emits EMF log showing fewer DynamoDBCalls when DATALOADER_ENABLED=true vs false', async () => {
    const send = jest.fn(async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const cmdName = cmd.constructor.name;
      if (cmdName === 'QueryCommand') {
        return {
          Items: [
            {
              PK: 'POST#post-1',
              SK: 'META',
              id: 'post-1',
              title: 'P1',
              content: 'C1',
              authorId: 'user-1',
              tags: [],
              published: true,
              createdAt: '2026-12-01T00:00:00Z',
              updatedAt: '2026-12-01T00:00:00Z',
            },
            {
              PK: 'POST#post-2',
              SK: 'META',
              id: 'post-2',
              title: 'P2',
              content: 'C2',
              authorId: 'user-2',
              tags: [],
              published: true,
              createdAt: '2026-12-01T00:01:00Z',
              updatedAt: '2026-12-01T00:01:00Z',
            },
            {
              PK: 'POST#post-3',
              SK: 'META',
              id: 'post-3',
              title: 'P3',
              content: 'C3',
              authorId: 'user-3',
              tags: [],
              published: true,
              createdAt: '2026-12-01T00:02:00Z',
              updatedAt: '2026-12-01T00:02:00Z',
            },
          ],
        };
      }
      if (cmdName === 'BatchGetCommand') {
        return {
          Responses: {
            'test-table': [
              { id: 'user-1', email: 'u1@test.com', name: 'U1', role: 'USER', createdAt: '2026-12-01T00:00:00Z' },
              { id: 'user-2', email: 'u2@test.com', name: 'U2', role: 'USER', createdAt: '2026-12-01T00:00:00Z' },
              { id: 'user-3', email: 'u3@test.com', name: 'U3', role: 'USER', createdAt: '2026-12-01T00:00:00Z' },
            ],
          },
        };
      }
      if (cmdName === 'GetCommand') {
        const pk = String((cmd.input.Key as Record<string, string>).PK);
        const id = pk.replace('USER#', '');
        return {
          Item: { id, email: `${id}@test.com`, name: id, role: 'USER', createdAt: '2026-12-01T00:00:00Z' },
        };
      }
      return {};
    });

    const mockClient = { send } as unknown as DynamoDBDocumentClient;
    const server = createGraphqlServer();
    const query = `
      query ListPostsWithAuthors {
        posts(limit: 3) {
          edges {
            node {
              id
              author { id name }
            }
          }
        }
      }
    `;

    const logged: Record<string, unknown>[] = [];
    jest.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      if (typeof msg === 'string' && msg.startsWith('{')) {
        logged.push(JSON.parse(msg));
      }
    });

    // 1. DataLoader ON: 1 Query + 1 BatchGet = 2 DynamoDBCalls
    process.env.DATALOADER_ENABLED = 'true';
    const ctxOn = await createGraphqlContext({
      repoOptions: { client: mockClient, tableName: 'test-table' },
    });
    const resOn = await server.executeOperation({ query }, { contextValue: ctxOn });
    expect(resOn.body.kind).toBe('single');

    // 2. DataLoader OFF: 1 Query + 3 GetItem = 4 DynamoDBCalls
    process.env.DATALOADER_ENABLED = 'false';
    const ctxOff = await createGraphqlContext({
      repoOptions: { client: mockClient, tableName: 'test-table' },
    });
    const resOff = await server.executeOperation({ query }, { contextValue: ctxOff });
    expect(resOff.body.kind).toBe('single');
    await server.stop();

    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatchObject({
      OperationName: 'ListPostsWithAuthors',
      ApiType: 'GraphQL',
      DataLoaderEnabled: 'true',
      DynamoDBCalls: 2,
    });
    expect(logged[1]).toMatchObject({
      OperationName: 'ListPostsWithAuthors',
      ApiType: 'GraphQL',
      DataLoaderEnabled: 'false',
      DynamoDBCalls: 4,
    });
    expect((logged[0].DynamoDBCalls as number)).toBeLessThan(logged[1].DynamoDBCalls as number);
  });

  it('REST handler emits CloudWatch EMF JSON with ApiType=REST, fixed DataLoaderEnabled=true, and no duplicate metric fields', async () => {
    process.env.DATALOADER_ENABLED = 'false';

    const logged: Record<string, unknown>[] = [];
    jest.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      if (typeof msg === 'string' && msg.startsWith('{')) {
        logged.push(JSON.parse(msg));
      }
    });

    const fakeRepo = {
      listPosts: jest.fn().mockResolvedValue({
        edges: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      }),
    };
    const handler = createRestHandler(fakeRepo as any);
    const event = {
      rawPath: '/dev/rest/posts',
      requestContext: { http: { method: 'GET' }, stage: 'dev' },
      queryStringParameters: {},
    } as unknown as APIGatewayProxyEventV2;

    const res = await handler(event);
    expect(res.statusCode).toBe(200);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      OperationName: 'GET /rest/posts',
      ApiType: 'REST',
      DataLoaderEnabled: 'true',
    });
    expect(logged[0]).not.toHaveProperty('durationMs');
    expect(logged[0]).not.toHaveProperty('dynamoCalls');
    expect((logged[0]._aws as { CloudWatchMetrics: Array<{ Namespace: string }> }).CloudWatchMetrics[0].Namespace).toBe(
      EMF_NAMESPACE
    );
  });
});
