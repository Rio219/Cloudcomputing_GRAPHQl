import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { BlogRepository, Comment, Post, User } from '../../src/db/repo';
import { createRestHandler, normalizePath } from '../../src/rest/handler';
import { InvalidCursorError } from '../../src/lib/pagination';

function makeEvent(
  rawPath: string,
  options: { method?: string; stage?: string; query?: Record<string, string> } = {}
): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: `${options.method || 'GET'} ${rawPath}`,
    rawPath,
    rawQueryString: '',
    headers: {},
    queryStringParameters: options.query,
    requestContext: {
      accountId: '962018754999',
      apiId: 'testapi',
      domainName: 'testapi.execute-api.us-east-1.amazonaws.com',
      domainPrefix: 'testapi',
      http: {
        method: options.method || 'GET',
        path: rawPath,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'jest',
      },
      requestId: 'req-1',
      routeKey: `${options.method || 'GET'} ${rawPath}`,
      stage: options.stage || 'dev',
      time: '16/Dec/2026:15:00:00 +0000',
      timeEpoch: 1797433200000,
    },
    isBase64Encoded: false,
  };
}

describe('REST baseline handler', () => {
  const sampleUser: User = {
    id: 'user-001',
    email: 'user001@blog.example.com',
    name: 'Author 001',
    role: 'ADMIN',
    createdAt: '2026-12-01T00:01:00.000Z',
  };

  const samplePost: Post = {
    id: 'post-0001',
    title: 'Hello Serverless',
    content: 'Body',
    authorId: 'user-001',
    tags: ['graphql'],
    published: true,
    createdAt: '2026-12-01T01:01:00.000Z',
    updatedAt: '2026-12-01T01:01:00.000Z',
  };

  const sampleComment: Comment = {
    id: 'comment-00001',
    postId: 'post-0001',
    authorId: 'user-002',
    content: 'Great post!',
    createdAt: '2026-12-02T00:00:10.000Z',
  };

  function createMockRepo() {
    return {
      listPosts: jest.fn(),
      getPostById: jest.fn(),
      getUserById: jest.fn(),
      listCommentsByPost: jest.fn(),
    } as unknown as jest.Mocked<Pick<BlogRepository, 'listPosts' | 'getPostById' | 'getUserById' | 'listCommentsByPost'>>;
  }

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('normalizePath strips API Gateway stage prefix and trailing slash', () => {
    expect(normalizePath('/dev/rest/posts/', 'dev')).toBe('/rest/posts');
    expect(normalizePath('/rest/posts/post-0001', '$default')).toBe('/rest/posts/post-0001');
  });

  it('GET /rest/posts returns paginated list', async () => {
    const repo = createMockRepo();
    repo.listPosts.mockResolvedValueOnce({
      edges: [{ node: samplePost, cursor: 'cur1' }],
      pageInfo: { hasNextPage: true, endCursor: 'cur1' },
    });

    const handler = createRestHandler(repo as unknown as BlogRepository);
    const res = await handler(makeEvent('/dev/rest/posts', { query: { limit: '10' } }));

    expect(res.statusCode).toBe(200);
    expect(repo.listPosts).toHaveBeenCalledWith({ limit: 10, cursor: undefined });
    const body = JSON.parse(res.body as string);
    expect(body.count).toBe(1);
    expect(body.items[0].id).toBe('post-0001');
    expect(body.pageInfo.hasNextPage).toBe(true);
  });

  it('GET /rest/posts/{id} returns 200 when found and 404 when missing', async () => {
    const repo = createMockRepo();
    repo.getPostById.mockResolvedValueOnce(samplePost).mockResolvedValueOnce(null);

    const handler = createRestHandler(repo as unknown as BlogRepository);

    const ok = await handler(makeEvent('/dev/rest/posts/post-0001'));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body as string).title).toBe('Hello Serverless');

    const missing = await handler(makeEvent('/dev/rest/posts/post-9999'));
    expect(missing.statusCode).toBe(404);
  });

  it('GET /rest/users/{id} returns 200 when found and 404 when missing', async () => {
    const repo = createMockRepo();
    repo.getUserById.mockResolvedValueOnce(sampleUser).mockResolvedValueOnce(null);

    const handler = createRestHandler(repo as unknown as BlogRepository);

    const ok = await handler(makeEvent('/dev/rest/users/user-001'));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body as string).email).toBe('user001@blog.example.com');

    const missing = await handler(makeEvent('/dev/rest/users/unknown'));
    expect(missing.statusCode).toBe(404);
  });

  it('GET /rest/posts/{id}/comments returns comments for post', async () => {
    const repo = createMockRepo();
    repo.listCommentsByPost.mockResolvedValueOnce({
      edges: [{ node: sampleComment, cursor: 'c-cur' }],
      pageInfo: { hasNextPage: false, endCursor: 'c-cur' },
    });

    const handler = createRestHandler(repo as unknown as BlogRepository);
    const res = await handler(
      makeEvent('/dev/rest/posts/post-0001/comments', { query: { limit: '5' } })
    );

    expect(res.statusCode).toBe(200);
    expect(repo.listCommentsByPost).toHaveBeenCalledWith('post-0001', {
      limit: 5,
      cursor: undefined,
    });
    const body = JSON.parse(res.body as string);
    expect(body.postId).toBe('post-0001');
    expect(body.items[0].id).toBe('comment-00001');
  });

  it('returns 400 on invalid cursor or invalid limit, and 405 on non-GET method', async () => {
    const repo = createMockRepo();
    repo.listPosts.mockRejectedValueOnce(new InvalidCursorError('Malformed cursor'));

    const handler = createRestHandler(repo as unknown as BlogRepository);

    const badCursor = await handler(makeEvent('/dev/rest/posts', { query: { cursor: 'bad' } }));
    expect(badCursor.statusCode).toBe(400);

    const badLimit = await handler(makeEvent('/dev/rest/posts', { query: { limit: '-3' } }));
    expect(badLimit.statusCode).toBe(400);

    const notAllowed = await handler(makeEvent('/dev/rest/posts', { method: 'POST' }));
    expect(notAllowed.statusCode).toBe(405);
  });
});
