import { BatchWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createDynamoClient, getTableName } from '../src/db/client';
import { commentItemKeys, postItemKeys, userItemKeys } from '../src/db/repo';

export interface SeedOptions {
  usersCount?: number;
  postsCount?: number;
  commentsCount?: number;
  tableName?: string;
  concurrency?: number;
}

const MAX_BATCH_WRITE_ITEMS = 25;
const MAX_RETRY_ATTEMPTS = 8;

const SAMPLE_TAGS = [
  'graphql',
  'serverless',
  'aws-lambda',
  'dynamodb',
  'apollo-server',
  'nodejs',
  'typescript',
  'cloud-computing',
  'dataloader',
  'api-gateway',
];

const TOPIC_PREFIXES = [
  'Designing Single-Table Schemas for',
  'Eliminating N+1 Queries with DataLoader in',
  'Relay Cursor Pagination Deep Dive for',
  'Benchmarking GraphQL vs REST Latency on',
  'Cold-Start Optimization Techniques for',
  'Securing Serverless APIs with JWT HS256 on',
  'Structured CloudWatch Observability for',
  'Scaling On-Demand Workloads with',
  'Deploying Production Micro-Backends on',
  'Comparing Payload Efficiency in',
];

const TOPIC_SUFFIXES = [
  'AWS Lambda ARM64',
  'Amazon DynamoDB',
  'Apollo Server v4',
  'Amazon API Gateway HTTP API',
  'Serverless GraphQL Blogs',
];

const COMMENT_TEMPLATES = [
  'Great explanation of the single-table access patterns!',
  'The cursor pagination breakdown really clarified ExclusiveStartKey for me.',
  'Comparing DataLoader batching metrics in CloudWatch makes the win super obvious.',
  'Thanks for sharing the ARM64 cold-start observations on Learner Lab.',
  'How does this behave when a post has hundreds of comments?',
  'Love the clean separation between the GraphQL resolvers and shared repository layer.',
  'Keeping REST and GraphQL on the exact same repo.ts makes the benchmark fair.',
  'Helpful write-up—we applied the same GSI1 pattern to our feed query.',
  'Base64 cursor encoding keeps the frontend pagination logic super clean.',
  'Looking forward to the Phase 3 caching benchmark with Redis!',
];

function pad(num: number, width: number): string {
  return String(num).padStart(width, '0');
}

export function generateSeedItems(
  usersCount = 50,
  postsCount = 500,
  commentsCount = 5000
): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  // Fixed deterministic anchor timestamp for reproducible ordering
  const baseEpochMs = Date.parse('2026-12-01T00:00:00.000Z');

  // 1. Users (50)
  for (let u = 1; u <= usersCount; u += 1) {
    const id = `user-${pad(u, 3)}`;
    const email = `user${pad(u, 3)}@blog.example.com`;
    const createdAt = new Date(baseEpochMs + u * 60_000).toISOString();
    items.push({
      ...userItemKeys(id, email),
      entityType: 'USER',
      id,
      email,
      name: `Author ${pad(u, 3)}`,
      bio: `Cloud & Serverless engineer #${u} writing about GraphQL and AWS.`,
      role: u === 1 ? 'ADMIN' : 'USER',
      createdAt,
    });
  }

  // 2. Posts (500)
  for (let p = 1; p <= postsCount; p += 1) {
    const id = `post-${pad(p, 4)}`;
    const authorIndex = ((p - 1) % usersCount) + 1;
    const authorId = `user-${pad(authorIndex, 3)}`;
    // Strictly increasing timestamps (1 minute apart) for deterministic GSI1 ordering
    const createdAt = new Date(baseEpochMs + 3_600_000 + p * 60_000).toISOString();
    const prefix = TOPIC_PREFIXES[(p - 1) % TOPIC_PREFIXES.length];
    const suffix = TOPIC_SUFFIXES[Math.floor((p - 1) / TOPIC_PREFIXES.length) % TOPIC_SUFFIXES.length];
    const tags = [
      SAMPLE_TAGS[(p - 1) % SAMPLE_TAGS.length],
      SAMPLE_TAGS[(p + 2) % SAMPLE_TAGS.length],
      SAMPLE_TAGS[(p + 5) % SAMPLE_TAGS.length],
    ];

    items.push({
      ...postItemKeys(id, createdAt),
      entityType: 'POST',
      id,
      title: `${prefix} ${suffix} (#${p})`,
      content: `Article #${p} by ${authorId}. Covers DynamoDB single-table modeling, Relay cursor pagination, and DataLoader batching in Serverless GraphQL Blog API.`,
      authorId,
      tags,
      published: true,
      createdAt,
      updatedAt: createdAt,
    });
  }

  // 3. Comments (5000 -> 10 per post by default)
  for (let c = 1; c <= commentsCount; c += 1) {
    const id = `comment-${pad(c, 5)}`;
    const postIndex = ((c - 1) % postsCount) + 1;
    const postId = `post-${pad(postIndex, 4)}`;
    const authorIndex = ((c * 7 - 1) % usersCount) + 1;
    const authorId = `user-${pad(authorIndex, 3)}`;
    const createdAt = new Date(baseEpochMs + 86_400_000 + c * 10_000).toISOString();
    const content = `${COMMENT_TEMPLATES[(c - 1) % COMMENT_TEMPLATES.length]} (ref #${c})`;

    items.push({
      ...commentItemKeys(postId, authorId, createdAt, id),
      entityType: 'COMMENT',
      id,
      postId,
      authorId,
      content,
      createdAt,
    });
  }

  return items;
}

async function writeBatchWithRetry(
  client: DynamoDBDocumentClient,
  tableName: string,
  batch: Record<string, unknown>[]
): Promise<void> {
  let pending = batch.map((Item) => ({ PutRequest: { Item } }));
  let attempt = 0;

  while (pending.length > 0) {
    const res = await client.send(
      new BatchWriteCommand({
        RequestItems: {
          [tableName]: pending,
        },
      })
    );

    const unprocessed = res.UnprocessedItems?.[tableName] ?? [];
    if (unprocessed.length === 0) {
      return;
    }

    attempt += 1;
    if (attempt >= MAX_RETRY_ATTEMPTS) {
      throw new Error(`BatchWriteItem failed after ${MAX_RETRY_ATTEMPTS} retries (${unprocessed.length} items remaining)`);
    }

    pending = unprocessed as typeof pending;
    const backoffMs = Math.min(2000, 100 * 2 ** (attempt - 1));
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }
}

export async function seedTable(
  client: DynamoDBDocumentClient,
  options: SeedOptions = {}
): Promise<{ users: number; posts: number; comments: number; total: number; durationMs: number }> {
  const usersCount = options.usersCount ?? 50;
  const postsCount = options.postsCount ?? 500;
  const commentsCount = options.commentsCount ?? 5000;
  const tableName = options.tableName ?? getTableName();
  const concurrency = options.concurrency ?? 8;

  const startedAt = Date.now();
  const allItems = generateSeedItems(usersCount, postsCount, commentsCount);
  const batches: Record<string, unknown>[][] = [];

  for (let i = 0; i < allItems.length; i += MAX_BATCH_WRITE_ITEMS) {
    batches.push(allItems.slice(i, i + MAX_BATCH_WRITE_ITEMS));
  }

  console.log(
    `Seeding table "${tableName}" with ${usersCount} users, ${postsCount} posts, ${commentsCount} comments (${allItems.length} total items in ${batches.length} batches)...`
  );

  let completedBatches = 0;
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < batches.length) {
      const current = nextIndex;
      nextIndex += 1;
      await writeBatchWithRetry(client, tableName, batches[current]);
      completedBatches += 1;
      if (completedBatches % 40 === 0 || completedBatches === batches.length) {
        console.log(`Progress: ${completedBatches}/${batches.length} batches written`);
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, batches.length) }, () => worker());
  await Promise.all(workers);

  const durationMs = Date.now() - startedAt;
  console.log(`Seed complete: ${allItems.length} items written to "${tableName}" in ${durationMs}ms.`);

  return {
    users: usersCount,
    posts: postsCount,
    comments: commentsCount,
    total: allItems.length,
    durationMs,
  };
}

function parseCliArg(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  if (!match) return fallback;
  const parsed = Number.parseInt(match.slice(prefix.length), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function main(): Promise<void> {
  const usersCount = parseCliArg('users', 50);
  const postsCount = parseCliArg('posts', 500);
  const commentsCount = parseCliArg('comments', 5000);
  const tableName = getTableName();
  const client = createDynamoClient();

  await seedTable(client, { usersCount, postsCount, commentsCount, tableName });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
