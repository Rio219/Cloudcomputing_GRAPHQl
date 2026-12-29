import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import {
  BENCHMARK_GRAPHQL_QUERIES,
  computeFairRestBytes,
  computeLambdaArm64Cost,
  computeMean,
  computePercentile,
  formatNon2xxRate,
  formatSummaryCsv,
  formatSummaryMarkdown,
  summarizeBenchmarkRecords,
  type BenchmarkRecord,
} from '../../src/lib/benchmark-stats';
import { createGraphqlContext, createGraphqlServer } from '../../src/graphql/handler';
import { createRestHandler } from '../../src/rest/handler';
import { generateSeedItems } from '../../scripts/seed';
import { loadConfigFromEnv, normalizeRestBaseUrl, runBenchmark } from '../../scripts/benchmark';

/**
 * In-memory DynamoDB mock backed by the exact 5,550-item dataset from scripts/seed.ts.
 * Supports GetCommand, BatchGetCommand, and QueryCommand (GSI1 posts feed & PK comments).
 */
function createSeededMockDynamoClient(): DynamoDBDocumentClient {
  const items = generateSeedItems(50, 500, 5000);
  const byKey = new Map<string, Record<string, unknown>>();
  const postsDesc: Record<string, unknown>[] = [];
  const commentsByPost = new Map<string, Record<string, unknown>[]>();

  for (const item of items) {
    byKey.set(`${item.PK}|${item.SK}`, item);
    if (item.entityType === 'POST') {
      postsDesc.push(item);
    } else if (item.entityType === 'COMMENT') {
      const pk = String(item.PK);
      const list = commentsByPost.get(pk) ?? [];
      list.push(item);
      commentsByPost.set(pk, list);
    }
  }

  postsDesc.sort((a, b) => String(b.GSI1SK).localeCompare(String(a.GSI1SK)));
  for (const list of commentsByPost.values()) {
    list.sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
  }

  const send = jest.fn(
    async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const cmdName = cmd.constructor.name;

      if (cmdName === 'GetCommand') {
        const key = cmd.input.Key as { PK: string; SK: string };
        return { Item: byKey.get(`${key.PK}|${key.SK}`) };
      }

      if (cmdName === 'BatchGetCommand') {
        const reqItems = cmd.input.RequestItems as Record<
          string,
          { Keys: Array<{ PK: string; SK: string }> }
        >;
        const responses: Record<string, Record<string, unknown>[]> = {};
        for (const [tableName, tableReq] of Object.entries(reqItems)) {
          responses[tableName] = tableReq.Keys.map((k) => byKey.get(`${k.PK}|${k.SK}`)).filter(
            (v): v is Record<string, unknown> => Boolean(v)
          );
        }
        return { Responses: responses };
      }

      if (cmdName === 'QueryCommand') {
        const limit = (cmd.input.Limit as number | undefined) ?? 20;
        const values = (cmd.input.ExpressionAttributeValues ?? {}) as Record<string, string>;
        if (cmd.input.IndexName === 'GSI1' && values[':pk'] === 'POSTS') {
          const slice = postsDesc.slice(0, limit);
          const hasMore = postsDesc.length > limit;
          const last = slice[slice.length - 1];
          return {
            Items: slice,
            LastEvaluatedKey: hasMore && last
              ? { PK: last.PK, SK: last.SK, GSI1PK: last.GSI1PK, GSI1SK: last.GSI1SK }
              : undefined,
          };
        }
        if (values[':pk'] && values[':pk'].startsWith('POST#')) {
          const allComments = commentsByPost.get(values[':pk']) ?? [];
          const slice = allComments.slice(0, limit);
          const hasMore = allComments.length > limit;
          const last = slice[slice.length - 1];
          return {
            Items: slice,
            LastEvaluatedKey: hasMore && last ? { PK: last.PK, SK: last.SK } : undefined,
          };
        }
      }

      return {};
    }
  );

  return { send } as unknown as DynamoDBDocumentClient;
}

describe('Benchmark Statistics & Cost Utilities', () => {
  it('computes percentiles (p50, p95) and mean accurately', () => {
    expect(computePercentile([], 50)).toBeNull();
    expect(computeMean([])).toBeNull();
    expect(computePercentile([42], 95)).toBe(42);
    expect(computeMean([10, 20, 30])).toBe(20);

    const sample = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(computePercentile(sample, 50)).toBeCloseTo(55, 5);
    expect(computePercentile(sample, 95)).toBeCloseTo(95.5, 5);
    expect(() => computePercentile(sample, 105)).toThrow(RangeError);
  });

  it('computes fair (deduplicated) REST bytes by removing redundant edges copy', () => {
    const post = { id: 'post-0001', title: 'Hello', content: 'Long body text for test' };
    const listBody = JSON.stringify({
      items: [post],
      edges: [{ node: post, cursor: 'abc123' }],
      pageInfo: { hasNextPage: true, endCursor: 'abc123' },
      count: 1,
    });

    const { rawBytes, dedupBytes } = computeFairRestBytes(listBody);
    const expectedDedup = Buffer.byteLength(
      JSON.stringify({ items: [post], pageInfo: { hasNextPage: true, endCursor: 'abc123' } }),
      'utf8'
    );
    expect(rawBytes).toBe(Buffer.byteLength(listBody, 'utf8'));
    expect(dedupBytes).toBe(expectedDedup);
    expect(dedupBytes).toBeLessThan(rawBytes);

    // Single entity response (no edges) -> dedupBytes equals rawBytes
    const singleBody = JSON.stringify({ id: 'user-001', name: 'Author 001' });
    const single = computeFairRestBytes(singleBody);
    expect(single.dedupBytes).toBe(single.rawBytes);
  });

  it('tracks all non-2xx HTTP status codes (429, 500, 503) in summary and formats CSV/Markdown', () => {
    const records: BenchmarkRecord[] = [
      {
        label: 'dl-on',
        scenario: 'S2',
        api: 'GraphQL',
        vu: 10,
        phase: 'cold',
        status: 200,
        requestsCount: 1,
        httpStatuses: [200],
        rawBytes: 1200,
        dedupBytes: 1200,
        latencyMs: 520,
        timestamp: '2026-12-28T00:00:00.000Z',
      },
      {
        label: 'dl-on',
        scenario: 'S2',
        api: 'GraphQL',
        vu: 10,
        phase: 'warm',
        status: 200,
        requestsCount: 1,
        httpStatuses: [200],
        rawBytes: 1200,
        dedupBytes: 1200,
        latencyMs: 40,
        timestamp: '2026-12-28T00:00:01.000Z',
      },
      {
        label: 'dl-on',
        scenario: 'S2',
        api: 'GraphQL',
        vu: 10,
        phase: 'warm',
        status: 200,
        requestsCount: 1,
        httpStatuses: [200],
        rawBytes: 1200,
        dedupBytes: 1200,
        latencyMs: 60,
        timestamp: '2026-12-28T00:00:02.000Z',
      },
      {
        label: 'dl-on',
        scenario: 'S2',
        api: 'GraphQL',
        vu: 10,
        phase: 'warm',
        status: 429,
        requestsCount: 1,
        httpStatuses: [429],
        rawBytes: 40,
        dedupBytes: 40,
        latencyMs: 12,
        timestamp: '2026-12-28T00:00:03.000Z',
      },
      {
        label: 'dl-on',
        scenario: 'S2',
        api: 'GraphQL',
        vu: 10,
        phase: 'warm',
        status: 503,
        requestsCount: 1,
        httpStatuses: [503],
        rawBytes: 45,
        dedupBytes: 45,
        latencyMs: 15,
        timestamp: '2026-12-28T00:00:04.000Z',
      },
    ];

    const rate = formatNon2xxRate(records);
    expect(rate.non2xxTasks).toBe(2);
    expect(rate.formatted).toBe('40.0% (429:1, 503:1)');

    const summary = summarizeBenchmarkRecords(records);
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      label: 'dl-on',
      scenario: 'S2',
      api: 'GraphQL',
      vus: 10,
      requestsPerTask: 1,
      avgRawBytes: 1200,
      avgFairBytes: 1200,
      p50Ms: 50,
      meanMs: 50,
      coldStartMs: 520,
      non2xxRate: '40.0% (429:1, 503:1)',
    });

    const csv = formatSummaryCsv(summary);
    expect(csv).toContain(
      'Label,Scenario,API,VUs,Requests/Task,Avg Raw Bytes,Avg Fair Bytes,p50 (ms),p95 (ms),Mean (ms),Cold Start (ms),Non-2xx Rate (by status)'
    );
    // Comma inside Non-2xx rate must be RFC 4180 quoted
    expect(csv).toContain('"40.0% (429:1, 503:1)"');

    const md = formatSummaryMarkdown(summary);
    expect(md).toContain('| dl-on | S2 | GraphQL | 10 | 1 | 1200 | 1200 | 50.0 |');
    expect(md).toContain('40.0% (429:1, 503:1)');
  });

  it('estimates AWS Lambda ARM64 cost for 256 MB vs 512 MB accurately', () => {
    const c512 = computeLambdaArm64Cost(512, 50, 1);
    expect(c512.gbSecondsPerMillion).toBe(25000); // 0.5 GB * 0.05 s * 1M
    expect(c512.computeCostPerMillionUsd).toBeCloseTo(0.3333, 4);
    expect(c512.requestCostPerMillionUsd).toBe(0.2);
    expect(c512.totalCostPerMillionUsd).toBeCloseTo(0.5333, 4);

    const c256 = computeLambdaArm64Cost(256, 75, 1);
    expect(c256.gbSecondsPerMillion).toBe(18750); // 0.25 GB * 0.075 s * 1M
    expect(c256.totalCostPerMillionUsd).toBeLessThan(c512.totalCostPerMillionUsd);

    // REST S2 = 11 invocations per task
    const rest512 = computeLambdaArm64Cost(512, 165, 11);
    expect(rest512.requestCostPerMillionUsd).toBeCloseTo(2.2, 4);
  });

  it('normalizes REST_BASE_URL and parses benchmark env config', () => {
    expect(normalizeRestBaseUrl('https://api.example.com/dev/')).toBe('https://api.example.com/dev');
    expect(normalizeRestBaseUrl('https://api.example.com/dev/rest/')).toBe(
      'https://api.example.com/dev'
    );

    const cfg = loadConfigFromEnv({
      API_BASE_URL: 'https://api.example.com/dev/',
      ITERATIONS: '20',
      VUS: '1,5',
      LABEL: 'mem-256',
      SCENARIOS: 'S2',
    });
    expect(cfg.graphqlUrl).toBe('https://api.example.com/dev/graphql');
    expect(cfg.restBaseUrl).toBe('https://api.example.com/dev');
    expect(cfg.iterations).toBe(20);
    expect(cfg.vus).toEqual([1, 5]);
    expect(cfg.label).toBe('mem-256');
    expect(cfg.scenarios).toEqual(['S2']);
  });
});

describe('Week 4 Benchmark Scenarios against Seeded Dataset (5,550 items)', () => {
  const originalDataLoader = process.env.DATALOADER_ENABLED;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalDataLoader === undefined) {
      delete process.env.DATALOADER_ENABLED;
    } else {
      process.env.DATALOADER_ENABLED = originalDataLoader;
    }
  });

  it('verifies S1, S2, S3 GraphQL queries pass depthLimit(5) and DataLoader cuts S2 DB calls from 11 to 2', async () => {
    const mockClient = createSeededMockDynamoClient();
    const server = createGraphqlServer();

    try {
      // S1
      process.env.DATALOADER_ENABLED = 'true';
      const ctxS1 = await createGraphqlContext({
        repoOptions: { client: mockClient, tableName: 'blog-table-dev' },
      });
      const resS1 = await server.executeOperation(
        { query: BENCHMARK_GRAPHQL_QUERIES.S1.query, variables: { limit: 10 } },
        { contextValue: ctxS1 }
      );
      expect(resS1.body.kind).toBe('single');
      if (resS1.body.kind === 'single') {
        expect(resS1.body.singleResult.errors).toBeUndefined();
        expect((resS1.body.singleResult.data as any).posts.edges).toHaveLength(10);
      }
      expect(ctxS1.getDynamoCalls?.()).toBe(1);

      // S2 DataLoader ON vs OFF
      const ctxS2On = await createGraphqlContext({
        repoOptions: { client: mockClient, tableName: 'blog-table-dev' },
      });
      const resS2On = await server.executeOperation(
        { query: BENCHMARK_GRAPHQL_QUERIES.S2.query, variables: { limit: 10 } },
        { contextValue: ctxS2On }
      );
      expect(resS2On.body.kind).toBe('single');
      if (resS2On.body.kind === 'single') {
        expect(resS2On.body.singleResult.errors).toBeUndefined();
        expect((resS2On.body.singleResult.data as any).posts.edges[0].node.author.name).toBe(
          'Author 050'
        );
      }
      expect(ctxS2On.getDynamoCalls?.()).toBe(2);

      process.env.DATALOADER_ENABLED = 'false';
      const ctxS2Off = await createGraphqlContext({
        repoOptions: { client: mockClient, tableName: 'blog-table-dev' },
      });
      const resS2Off = await server.executeOperation(
        { query: BENCHMARK_GRAPHQL_QUERIES.S2.query, variables: { limit: 10 } },
        { contextValue: ctxS2Off }
      );
      expect(resS2Off.body.kind).toBe('single');
      if (resS2Off.body.kind === 'single') {
        expect(resS2Off.body.singleResult.errors).toBeUndefined();
      }
      expect(ctxS2Off.getDynamoCalls?.()).toBe(11);

      // S3 (depth 5 — must pass depthLimit(5))
      process.env.DATALOADER_ENABLED = 'true';
      const ctxS3 = await createGraphqlContext({
        repoOptions: { client: mockClient, tableName: 'blog-table-dev' },
      });
      const resS3 = await server.executeOperation(
        {
          query: BENCHMARK_GRAPHQL_QUERIES.S3.query,
          variables: { id: 'post-0001', commentLimit: 10 },
        },
        { contextValue: ctxS3 }
      );
      expect(resS3.body.kind).toBe('single');
      if (resS3.body.kind === 'single') {
        expect(resS3.body.singleResult.errors).toBeUndefined();
        const post = (resS3.body.singleResult.data as any).post;
        expect(post.id).toBe('post-0001');
        expect(post.author.id).toBe('user-001');
        expect(post.comments.edges).toHaveLength(10);
        expect(post.comments.edges[0].node.author.name).toMatch(/^Author \d{3}$/);
      }
      // 1 GetItem (post) + 1 Query (comments) + 1 or 2 BatchGetItem (post author + comment authors)
      expect(ctxS3.getDynamoCalls?.()).toBeLessThanOrEqual(4);
    } finally {
      await server.stop();
    }
  });

  it('executes scripts/benchmark.ts end-to-end against local GraphQL & REST HTTP server and writes outputs', async () => {
    const mockClient = createSeededMockDynamoClient();
    const gqlServer = createGraphqlServer();
    const restHandler = createRestHandler(undefined, {
      client: mockClient,
      tableName: 'blog-table-dev',
    });

    const httpServer = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

      if (reqUrl.pathname === '/graphql' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          operationName?: string;
          query: string;
          variables?: Record<string, unknown>;
        };
        const ctx = await createGraphqlContext({
          repoOptions: { client: mockClient, tableName: 'blog-table-dev' },
        });
        const gqlRes = await gqlServer.executeOperation(payload, { contextValue: ctx });
        const body =
          gqlRes.body.kind === 'single' ? JSON.stringify(gqlRes.body.singleResult) : '{}';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }

      if (reqUrl.pathname.startsWith('/rest/')) {
        const queryParams: Record<string, string> = {};
        reqUrl.searchParams.forEach((v, k) => {
          queryParams[k] = v;
        });
        const event = {
          rawPath: reqUrl.pathname,
          queryStringParameters: queryParams,
          requestContext: { http: { method: req.method || 'GET' }, stage: '$default' },
        } as unknown as APIGatewayProxyEventV2;
        const lambdaRes = await restHandler(event);
        res.writeHead(lambdaRes.statusCode ?? 200, { 'Content-Type': 'application/json' });
        res.end(lambdaRes.body ?? '');
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const address = httpServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gql-bench-'));

    try {
      const result = await runBenchmark({
        graphqlUrl: `${baseUrl}/graphql`,
        restBaseUrl: baseUrl,
        iterations: 3,
        vus: [1],
        label: 'dl-on',
        phase: 'warm',
        scenarios: ['S1', 'S2', 'S3'],
        apis: ['GraphQL', 'REST'],
        postId: 'post-0001',
        postLimit: 10,
        commentLimit: 10,
        restFanoutConcurrency: 1,
        warmupRequests: 0,
        timeoutMs: 5000,
        outDir: tmpDir,
        append: false,
      });

      expect(result.summary).toHaveLength(6);
      expect(fs.existsSync(result.rawPath)).toBe(true);
      expect(fs.existsSync(result.csvPath)).toBe(true);
      expect(fs.existsSync(result.mdPath)).toBe(true);

      const s1Gql = result.summary.find((r) => r.scenario === 'S1' && r.api === 'GraphQL')!;
      const s1Rest = result.summary.find((r) => r.scenario === 'S1' && r.api === 'REST')!;
      const s2Gql = result.summary.find((r) => r.scenario === 'S2' && r.api === 'GraphQL')!;
      const s2Rest = result.summary.find((r) => r.scenario === 'S2' && r.api === 'REST')!;
      const s3Gql = result.summary.find((r) => r.scenario === 'S3' && r.api === 'GraphQL')!;
      const s3Rest = result.summary.find((r) => r.scenario === 'S3' && r.api === 'REST')!;

      // Exact HTTP request counts per task
      expect(s1Gql.requestsPerTask).toBe(1);
      expect(s1Rest.requestsPerTask).toBe(1);
      expect(s2Gql.requestsPerTask).toBe(1);
      expect(s2Rest.requestsPerTask).toBe(11); // 1 posts + 10 unique authors
      expect(s3Gql.requestsPerTask).toBe(1);
      expect(s3Rest.requestsPerTask).toBe(3); // 1 post + 1 post author + 1 comments list

      // GraphQL payload strictly smaller than even fair deduplicated REST payload on S1 & S2
      expect(s1Gql.avgFairBytes).toBeLessThan(s1Rest.avgFairBytes);
      expect(s1Rest.avgFairBytes).toBeLessThan(s1Rest.avgRawBytes);
      expect(s2Gql.avgFairBytes).toBeLessThan(s2Rest.avgFairBytes);
      expect(s3Gql.avgFairBytes).toBeLessThan(s3Rest.avgRawBytes);

      // Verify APPEND=true preserves previous records and adds new label
      const appendResult = await runBenchmark({
        graphqlUrl: `${baseUrl}/graphql`,
        restBaseUrl: baseUrl,
        iterations: 2,
        vus: [1],
        label: 'mem-256',
        phase: 'warm',
        scenarios: ['S2'],
        apis: ['GraphQL'],
        postId: 'post-0001',
        postLimit: 10,
        commentLimit: 10,
        restFanoutConcurrency: 1,
        warmupRequests: 0,
        timeoutMs: 5000,
        outDir: tmpDir,
        append: true,
      });

      expect(appendResult.allRecords).toHaveLength(result.newRecords.length + 2);
      expect(appendResult.summary).toHaveLength(7);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await gqlServer.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
