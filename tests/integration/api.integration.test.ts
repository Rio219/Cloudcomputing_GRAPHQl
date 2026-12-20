import {
  CreateTableCommand,
  DeleteTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
  waitUntilTableExists,
  waitUntilTableNotExists,
} from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import jwt from 'jsonwebtoken';
import { seedTable } from '../../scripts/seed';
import { createGraphqlContext, createGraphqlServer } from '../../src/graphql/handler';
import { EMF_NAMESPACE } from '../../src/lib/emf';
import { createRestHandler } from '../../src/rest/handler';

const REGION = process.env.AWS_REGION || 'us-east-1';
const ENDPOINT =
  process.env.USE_AWS_DYNAMODB === 'true'
    ? undefined
    : process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const TABLE_NAME = process.env.INTEGRATION_TABLE_NAME || 'blog-table-integration-test';
const JWT_SECRET = process.env.JWT_SECRET || 'integration-test-jwt-secret';

function makeRestEvent(
  rawPath: string,
  options: { method?: string; query?: Record<string, string> } = {}
): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: `${options.method || 'GET'} ${rawPath}`,
    rawPath,
    rawQueryString: '',
    headers: {},
    queryStringParameters: options.query,
    requestContext: {
      accountId: '000000000000',
      apiId: 'integration-test',
      domainName: 'localhost',
      domainPrefix: 'localhost',
      http: {
        method: options.method || 'GET',
        path: rawPath,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'jest-integration',
      },
      requestId: `req-${Date.now()}`,
      routeKey: `${options.method || 'GET'} ${rawPath}`,
      stage: 'dev',
      time: new Date().toUTCString(),
      timeEpoch: Date.now(),
    },
    isBase64Encoded: false,
  };
}

async function ensureFreshBlogTable(rawClient: DynamoDBClient, tableName: string): Promise<void> {
  try {
    await rawClient.send(new DescribeTableCommand({ TableName: tableName }));
    await rawClient.send(new DeleteTableCommand({ TableName: tableName }));
    await waitUntilTableNotExists({ client: rawClient, maxWaitTime: 30 }, { TableName: tableName });
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException) && (err as { name?: string })?.name !== 'ResourceNotFoundException') {
      throw err;
    }
  }

  await rawClient.send(
    new CreateTableCommand({
      TableName: tableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'PK', AttributeType: 'S' },
        { AttributeName: 'SK', AttributeType: 'S' },
        { AttributeName: 'GSI1PK', AttributeType: 'S' },
        { AttributeName: 'GSI1SK', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'GSI1',
          KeySchema: [
            { AttributeName: 'GSI1PK', KeyType: 'HASH' },
            { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        },
      ],
    })
  );

  await waitUntilTableExists({ client: rawClient, maxWaitTime: 30 }, { TableName: tableName });
}

describe('End-to-End Integration Tests (DynamoDB Local)', () => {
  let rawClient: DynamoDBClient;
  let docClient: DynamoDBDocumentClient;
  const server = createGraphqlServer();
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalDataLoader = process.env.DATALOADER_ENABLED;

  beforeAll(async () => {
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.TABLE_NAME = TABLE_NAME;

    rawClient = new DynamoDBClient({
      region: REGION,
      ...(ENDPOINT
        ? {
            endpoint: ENDPOINT,
            credentials: {
              accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'local',
              secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'local',
            },
          }
        : {}),
    });

    docClient = DynamoDBDocumentClient.from(rawClient, {
      marshallOptions: { removeUndefinedValues: true, convertEmptyValues: false },
      unmarshallOptions: { wrapNumbers: false },
    });

    await ensureFreshBlogTable(rawClient, TABLE_NAME);
    await seedTable(docClient, {
      usersCount: 5,
      postsCount: 15,
      commentsCount: 30,
      tableName: TABLE_NAME,
      concurrency: 4,
    });
  });

  afterAll(async () => {
    try {
      await rawClient.send(new DeleteTableCommand({ TableName: TABLE_NAME }));
    } catch {
      // Ignore cleanup error if table already deleted
    }
    rawClient.destroy();
    await server.stop();

    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
    if (originalDataLoader === undefined) {
      delete process.env.DATALOADER_ENABLED;
    } else {
      process.env.DATALOADER_ENABLED = originalDataLoader;
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.DATALOADER_ENABLED = 'true';
  });

  function signToken(sub: string): string {
    return jwt.sign({ sub }, JWT_SECRET, { expiresIn: '1h' });
  }

  it('GraphQL Query: lists posts with Relay cursor pagination and resolves authors & comments', async () => {
    const query = `
      query GetPostsPage($limit: Int, $cursor: String) {
        posts(limit: $limit, cursor: $cursor) {
          edges {
            cursor
            node {
              id
              title
              authorId
              author {
                id
                name
                email
              }
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;

    const ctx1 = await createGraphqlContext({ repoOptions: { client: docClient, tableName: TABLE_NAME } });
    const res1 = await server.executeOperation({ query, variables: { limit: 5 } }, { contextValue: ctx1 });
    expect(res1.body.kind).toBe('single');
    if (res1.body.kind !== 'single') return;

    expect(res1.body.singleResult.errors).toBeUndefined();
    const page1 = (res1.body.singleResult.data as any).posts;
    expect(page1.edges).toHaveLength(5);
    expect(page1.edges.map((e: any) => e.node.id)).toEqual([
      'post-0015',
      'post-0014',
      'post-0013',
      'post-0012',
      'post-0011',
    ]);
    expect(page1.edges[0].node.author.name).toBe('Author 005');
    expect(page1.pageInfo.hasNextPage).toBe(true);
    expect(page1.pageInfo.endCursor).toBeTruthy();

    // Fetch second page with cursor
    const ctx2 = await createGraphqlContext({ repoOptions: { client: docClient, tableName: TABLE_NAME } });
    const res2 = await server.executeOperation(
      { query, variables: { limit: 5, cursor: page1.pageInfo.endCursor } },
      { contextValue: ctx2 }
    );
    expect(res2.body.kind).toBe('single');
    if (res2.body.kind !== 'single') return;

    expect(res2.body.singleResult.errors).toBeUndefined();
    const page2 = (res2.body.singleResult.data as any).posts;
    expect(page2.edges.map((e: any) => e.node.id)).toEqual([
      'post-0010',
      'post-0009',
      'post-0008',
      'post-0007',
      'post-0006',
    ]);

    // Single post with comments
    const postQuery = `
      query GetPostDetail($id: ID!) {
        post(id: $id) {
          id
          title
          author { id name }
          comments(limit: 5) {
            edges {
              node { id content author { id name } }
            }
          }
        }
      }
    `;
    const ctx3 = await createGraphqlContext({ repoOptions: { client: docClient, tableName: TABLE_NAME } });
    const res3 = await server.executeOperation(
      { query: postQuery, variables: { id: 'post-0001' } },
      { contextValue: ctx3 }
    );
    expect(res3.body.kind).toBe('single');
    if (res3.body.kind !== 'single') return;
    expect(res3.body.singleResult.errors).toBeUndefined();
    const postDetail = (res3.body.singleResult.data as any).post;
    expect(postDetail.id).toBe('post-0001');
    expect(postDetail.author.id).toBe('user-001');
    expect(postDetail.comments.edges.length).toBeGreaterThanOrEqual(2);
  });

  it('GraphQL EMF & DataLoader: reduces DynamoDBCalls when DATALOADER_ENABLED=true vs false', async () => {
    const query = `
      query BenchmarkFeedWithAuthors {
        posts(limit: 10) {
          edges {
            node {
              id
              author { id name }
            }
          }
        }
      }
    `;

    const emfLogs: Record<string, unknown>[] = [];
    jest.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      if (typeof msg === 'string' && msg.includes('CloudWatchMetrics')) {
        emfLogs.push(JSON.parse(msg));
      }
    });

    process.env.DATALOADER_ENABLED = 'true';
    const ctxOn = await createGraphqlContext({ repoOptions: { client: docClient, tableName: TABLE_NAME } });
    const resOn = await server.executeOperation({ query }, { contextValue: ctxOn });
    expect(resOn.body.kind).toBe('single');

    process.env.DATALOADER_ENABLED = 'false';
    const ctxOff = await createGraphqlContext({ repoOptions: { client: docClient, tableName: TABLE_NAME } });
    const resOff = await server.executeOperation({ query }, { contextValue: ctxOff });
    expect(resOff.body.kind).toBe('single');

    expect(emfLogs).toHaveLength(2);
    const [onLog, offLog] = emfLogs;

    expect(onLog).toMatchObject({
      OperationName: 'BenchmarkFeedWithAuthors',
      ApiType: 'GraphQL',
      DataLoaderEnabled: 'true',
      DynamoDBCalls: 2, // 1 Query (posts) + 1 BatchGetItem (unique authors)
    });
    expect(offLog).toMatchObject({
      OperationName: 'BenchmarkFeedWithAuthors',
      ApiType: 'GraphQL',
      DataLoaderEnabled: 'false',
      DynamoDBCalls: 11, // 1 Query (posts) + 10 individual GetItem calls (N+1)
    });
    expect((onLog.DynamoDBCalls as number)).toBeLessThan(offLog.DynamoDBCalls as number);
  });

  it('GraphQL Mutations with JWT: enforces auth, ownership, full CRUD persistence, and depthLimit(5)', async () => {
    const createMutation = `
      mutation CreatePost($input: CreatePostInput!) {
        createPost(input: $input) {
          id
          title
          content
          authorId
          tags
          published
        }
      }
    `;

    // 1. Unauthenticated mutation must fail with UNAUTHENTICATED
    const anonCtx = await createGraphqlContext({ repoOptions: { client: docClient, tableName: TABLE_NAME } });
    const unauthRes = await server.executeOperation(
      {
        query: createMutation,
        variables: {
          input: { title: 'Unauthorized', content: 'Nope', authorId: 'user-001', tags: ['test'] },
        },
      },
      { contextValue: anonCtx }
    );
    expect(unauthRes.body.kind).toBe('single');
    if (unauthRes.body.kind === 'single') {
      expect(unauthRes.body.singleResult.errors?.[0].extensions?.code).toBe('UNAUTHENTICATED');
    }

    // 2. Authenticated user-001 creates a post
    const tokenUser1 = signToken('user-001');
    const ctxUser1 = await createGraphqlContext({
      authHeader: `Bearer ${tokenUser1}`,
      repoOptions: { client: docClient, tableName: TABLE_NAME },
    });
    const createRes = await server.executeOperation(
      {
        query: createMutation,
        variables: {
          input: {
            title: 'Integration Test Post',
            content: 'Stored in DynamoDB Local',
            authorId: 'spoofed-id-ignored',
            tags: ['integration', 'ci'],
            published: true,
          },
        },
      },
      { contextValue: ctxUser1 }
    );
    expect(createRes.body.kind).toBe('single');
    if (createRes.body.kind !== 'single') return;
    expect(createRes.body.singleResult.errors).toBeUndefined();
    const createdPost = (createRes.body.singleResult.data as any).createPost;
    expect(createdPost.authorId).toBe('user-001'); // derived from JWT sub
    expect(createdPost.title).toBe('Integration Test Post');

    // 3. Another user (user-002) cannot update user-001's post (FORBIDDEN)
    const updateMutation = `
      mutation UpdatePost($id: ID!, $input: UpdatePostInput!) {
        updatePost(id: $id, input: $input) { id title }
      }
    `;
    const ctxUser2 = await createGraphqlContext({
      authHeader: `Bearer ${signToken('user-002')}`,
      repoOptions: { client: docClient, tableName: TABLE_NAME },
    });
    const forbiddenRes = await server.executeOperation(
      { query: updateMutation, variables: { id: createdPost.id, input: { title: 'Hacked' } } },
      { contextValue: ctxUser2 }
    );
    expect(forbiddenRes.body.kind).toBe('single');
    if (forbiddenRes.body.kind === 'single') {
      expect(forbiddenRes.body.singleResult.errors?.[0].extensions?.code).toBe('FORBIDDEN');
    }

    // 4. Owner (user-001) updates the post and adds a comment
    const ctxOwnerUpdate = await createGraphqlContext({
      authHeader: `Bearer ${tokenUser1}`,
      repoOptions: { client: docClient, tableName: TABLE_NAME },
    });
    const updateRes = await server.executeOperation(
      {
        query: updateMutation,
        variables: { id: createdPost.id, input: { title: 'Updated Integration Post' } },
      },
      { contextValue: ctxOwnerUpdate }
    );
    expect(updateRes.body.kind).toBe('single');
    if (updateRes.body.kind === 'single') {
      expect(updateRes.body.singleResult.errors).toBeUndefined();
      expect((updateRes.body.singleResult.data as any).updatePost.title).toBe('Updated Integration Post');
    }

    const addCommentMutation = `
      mutation AddComment($input: AddCommentInput!) {
        addComment(input: $input) { id postId authorId content }
      }
    `;
    const commentRes = await server.executeOperation(
      {
        query: addCommentMutation,
        variables: {
          input: { postId: createdPost.id, authorId: 'ignored', content: 'Verified E2E comment!' },
        },
      },
      { contextValue: ctxUser2 }
    );
    expect(commentRes.body.kind).toBe('single');
    if (commentRes.body.kind === 'single') {
      expect(commentRes.body.singleResult.errors).toBeUndefined();
      expect((commentRes.body.singleResult.data as any).addComment.authorId).toBe('user-002');
    }

    // 5. Owner deletes the post
    const deleteMutation = `mutation DeletePost($id: ID!) { deletePost(id: $id) }`;
    const ctxOwnerDelete = await createGraphqlContext({
      authHeader: `Bearer ${tokenUser1}`,
      repoOptions: { client: docClient, tableName: TABLE_NAME },
    });
    const deleteRes = await server.executeOperation(
      { query: deleteMutation, variables: { id: createdPost.id } },
      { contextValue: ctxOwnerDelete }
    );
    expect(deleteRes.body.kind).toBe('single');
    if (deleteRes.body.kind === 'single') {
      expect(deleteRes.body.singleResult.errors).toBeUndefined();
      expect((deleteRes.body.singleResult.data as any).deletePost).toBe(true);
    }

    // 6. Query exceeding depthLimit(5) is blocked
    const deepQuery = `
      query TooDeep {
        posts(limit: 1) {
          edges {
            node {
              author {
                posts(limit: 1) {
                  edges {
                    node { id }
                  }
                }
              }
            }
          }
        }
      }
    `;
    const deepRes = await server.executeOperation({ query: deepQuery }, { contextValue: anonCtx });
    expect(deepRes.body.kind).toBe('single');
    if (deepRes.body.kind === 'single') {
      expect(deepRes.body.singleResult.errors?.length).toBeGreaterThan(0);
    }
  });

  it('REST Baseline: serves all 4 read-only endpoints with cursor pagination and EMF logs', async () => {
    const emfLogs: Record<string, unknown>[] = [];
    jest.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      if (typeof msg === 'string' && msg.includes('CloudWatchMetrics')) {
        emfLogs.push(JSON.parse(msg));
      }
    });

    const restHandler = createRestHandler(undefined, { client: docClient, tableName: TABLE_NAME });

    // 1. GET /rest/posts?limit=5
    const postsRes1 = await restHandler(makeRestEvent('/dev/rest/posts', { query: { limit: '5' } }));
    expect(postsRes1.statusCode).toBe(200);
    const postsBody1 = JSON.parse(postsRes1.body as string);
    expect(postsBody1.count).toBe(5);
    expect(postsBody1.items[0].id).toBe('post-0015');
    expect(postsBody1.pageInfo.hasNextPage).toBe(true);

    // 2. GET /rest/posts?limit=5&cursor=...
    const postsRes2 = await restHandler(
      makeRestEvent('/dev/rest/posts', {
        query: { limit: '5', cursor: postsBody1.pageInfo.endCursor },
      })
    );
    expect(postsRes2.statusCode).toBe(200);
    const postsBody2 = JSON.parse(postsRes2.body as string);
    expect(postsBody2.items[0].id).toBe('post-0010');

    // 3. GET /rest/posts/post-0001
    const singlePostRes = await restHandler(makeRestEvent('/dev/rest/posts/post-0001'));
    expect(singlePostRes.statusCode).toBe(200);
    expect(JSON.parse(singlePostRes.body as string).authorId).toBe('user-001');

    // 4. GET /rest/users/user-001
    const userRes = await restHandler(makeRestEvent('/dev/rest/users/user-001'));
    expect(userRes.statusCode).toBe(200);
    expect(JSON.parse(userRes.body as string).role).toBe('ADMIN');

    // 5. GET /rest/posts/post-0001/comments?limit=5
    const commentsRes = await restHandler(
      makeRestEvent('/dev/rest/posts/post-0001/comments', { query: { limit: '5' } })
    );
    expect(commentsRes.statusCode).toBe(200);
    expect(JSON.parse(commentsRes.body as string).count).toBeGreaterThanOrEqual(2);

    // 6. Verify EMF logs emitted for REST calls
    expect(emfLogs.length).toBeGreaterThanOrEqual(5);
    expect(emfLogs[0]).toMatchObject({
      OperationName: 'GET /rest/posts',
      ApiType: 'REST',
      DynamoDBCalls: 1,
    });
    expect(
      (emfLogs[0]._aws as { CloudWatchMetrics: Array<{ Namespace: string }> }).CloudWatchMetrics[0].Namespace
    ).toBe(EMF_NAMESPACE);
  });
});
