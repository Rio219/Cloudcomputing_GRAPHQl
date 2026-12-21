import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { BlogRepository, createRepository, type BlogRepositoryOptions } from '../db/repo';
import { emitEmfMetric } from '../lib/emf';
import { InvalidCursorError, normalizeLimit } from '../lib/pagination';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
};

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  };
}

/**
 * Strips the API Gateway stage prefix (e.g. "/dev") from rawPath if present,
 * returning a normalized path like "/rest/posts/post-0001".
 */
export function normalizePath(rawPath: string, stage?: string): string {
  let path = rawPath || '/';
  if (stage && stage !== '$default' && path.startsWith(`/${stage}/`)) {
    path = path.slice(stage.length + 1);
  } else if (stage && stage !== '$default' && path === `/${stage}`) {
    path = '/';
  }
  // Remove trailing slash (except root "/")
  if (path.length > 1 && path.endsWith('/')) {
    path = path.slice(0, -1);
  }
  return path;
}

function parseLimitParam(rawLimit?: string): number | undefined {
  if (rawLimit === undefined || rawLimit === '') {
    return undefined;
  }
  if (!/^\d+$/.test(rawLimit)) {
    throw new Error('Query parameter "limit" must be a positive integer');
  }
  const value = Number.parseInt(rawLimit, 10);
  if (value < 1) {
    throw new Error('Query parameter "limit" must be at least 1');
  }
  return normalizeLimit(value);
}

export function createRestHandler(
  repoOverride?: BlogRepository,
  repoOptions?: BlogRepositoryOptions
) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const startedAt = Date.now();
    const method = (event.requestContext?.http?.method || 'GET').toUpperCase();
    const stage = event.requestContext?.stage || process.env.STAGE;
    const path = normalizePath(event.rawPath || '/', stage);
    const query = event.queryStringParameters ?? {};

    let dynamoCalls = 0;
    const repo =
      repoOverride ??
      createRepository({
        ...(repoOptions ?? {}),
        onDynamoCall: (op) => {
          dynamoCalls += 1;
          repoOptions?.onDynamoCall?.(op);
        },
      });

    let operationName = `${method} ${path}`;
    let response: APIGatewayProxyStructuredResultV2;

    try {
      if (method !== 'GET') {
        response = jsonResponse(405, {
          error: 'MethodNotAllowed',
          message: 'REST baseline is read-only; only GET is supported',
        });
      } else if (path === '/rest/posts') {
        operationName = 'GET /rest/posts';
        // GET /rest/posts?limit=20&cursor=...
        const limit = parseLimitParam(query.limit);
        const connection = await repo.listPosts({ limit, cursor: query.cursor });
        response = jsonResponse(200, {
          items: connection.edges.map((e) => e.node),
          edges: connection.edges,
          pageInfo: connection.pageInfo,
          count: connection.edges.length,
        });
      } else {
        const postCommentsMatch = /^\/rest\/posts\/([^/]+)\/comments$/.exec(path);
        const postByIdMatch = /^\/rest\/posts\/([^/]+)$/.exec(path);
        const userByIdMatch = /^\/rest\/users\/([^/]+)$/.exec(path);

        if (postCommentsMatch) {
          operationName = 'GET /rest/posts/{id}/comments';
          // GET /rest/posts/{id}/comments?limit=20&cursor=...
          const postId = decodeURIComponent(postCommentsMatch[1]);
          const limit = parseLimitParam(query.limit);
          const connection = await repo.listCommentsByPost(postId, {
            limit,
            cursor: query.cursor,
          });
          response = jsonResponse(200, {
            postId,
            items: connection.edges.map((e) => e.node),
            edges: connection.edges,
            pageInfo: connection.pageInfo,
            count: connection.edges.length,
          });
        } else if (postByIdMatch) {
          operationName = 'GET /rest/posts/{id}';
          // GET /rest/posts/{id}
          const postId = decodeURIComponent(postByIdMatch[1]);
          const post = await repo.getPostById(postId);
          response = post
            ? jsonResponse(200, post)
            : jsonResponse(404, { error: 'NotFound', message: `Post "${postId}" not found` });
        } else if (userByIdMatch) {
          operationName = 'GET /rest/users/{id}';
          // GET /rest/users/{id}
          const userId = decodeURIComponent(userByIdMatch[1]);
          const user = await repo.getUserById(userId);
          response = user
            ? jsonResponse(200, user)
            : jsonResponse(404, { error: 'NotFound', message: `User "${userId}" not found` });
        } else {
          response = jsonResponse(404, {
            error: 'NotFound',
            message: `Unknown REST route: ${method} ${path}`,
          });
        }
      }
    } catch (err) {
      if (err instanceof InvalidCursorError) {
        response = jsonResponse(400, {
          error: 'InvalidCursor',
          message: err.message,
        });
      } else if (err instanceof Error && err.message.includes('Query parameter "limit"')) {
        response = jsonResponse(400, {
          error: 'InvalidLimit',
          message: err.message,
        });
      } else {
        console.error(
          JSON.stringify({
            level: 'ERROR',
            event: 'rest_baseline_error',
            method,
            path,
            message: err instanceof Error ? err.message : String(err),
            timestamp: new Date().toISOString(),
          })
        );
        response = jsonResponse(500, {
          error: 'InternalServerError',
          message: 'Unexpected error while processing REST request',
        });
      }
    }

    const durationMs = Date.now() - startedAt;
    emitEmfMetric({
      operationName,
      apiType: 'REST',
      // REST does not use DataLoader; keep constant true so the Dashboard REST baseline series stays visible when DATALOADER_ENABLED=false
      dataLoaderEnabled: true,
      latencyMs: durationMs,
      dynamoDbCalls: dynamoCalls,
      extra: {
        level: 'INFO',
        event: 'rest_baseline_request',
        stage: stage || 'dev',
        method,
        path,
        statusCode: response.statusCode,
        timestamp: new Date().toISOString(),
      },
    });

    return response;
  };
}

export const handler = createRestHandler();
