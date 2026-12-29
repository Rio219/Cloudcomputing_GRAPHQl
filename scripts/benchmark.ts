import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  BENCHMARK_GRAPHQL_QUERIES,
  computeFairRestBytes,
  formatSummaryCsv,
  formatSummaryMarkdown,
  summarizeBenchmarkRecords,
  type BenchmarkApi,
  type BenchmarkPhase,
  type BenchmarkRecord,
  type BenchmarkScenario,
  type BenchmarkSummaryRow,
} from '../src/lib/benchmark-stats';

export interface BenchmarkConfig {
  graphqlUrl: string;
  restBaseUrl: string;
  iterations: number;
  vus: number[];
  label: string;
  phase: BenchmarkPhase;
  scenarios: BenchmarkScenario[];
  apis: BenchmarkApi[];
  postId: string;
  postLimit: number;
  commentLimit: number;
  restFanoutConcurrency: number;
  warmupRequests: number;
  timeoutMs: number;
  outDir: string;
  append: boolean;
}

interface HttpResult {
  status: number;
  body: string;
  rawBytes: number;
  dedupBytes: number;
  error?: string;
}

interface TaskResult {
  status: number;
  requestsCount: number;
  httpStatuses: number[];
  rawBytes: number;
  dedupBytes: number;
  latencyMs: number;
  error?: string;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Normalizes REST_BASE_URL so both "https://api.example.com/dev" and
 * "https://api.example.com/dev/rest" produce paths starting with "/rest/...".
 */
export function normalizeRestBaseUrl(rawUrl: string): string {
  const trimmed = stripTrailingSlash(rawUrl.trim());
  if (trimmed.endsWith('/rest')) {
    return trimmed.slice(0, -'/rest'.length);
  }
  return trimmed;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`Environment variable ${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Environment variable ${name} must be a non-negative integer, got "${raw}"`);
  }
  return value;
}

function parseVus(raw: string | undefined): number[] {
  const input = raw && raw.trim().length > 0 ? raw : '1,5,10';
  const vus = input
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 1);
  if (vus.length === 0) {
    throw new Error(`Environment variable VUS must contain positive integers, got "${raw}"`);
  }
  return vus;
}

function parseScenarios(raw: string | undefined): BenchmarkScenario[] {
  const input = raw && raw.trim().length > 0 ? raw : 'S1,S2,S3';
  const allowed = new Set<BenchmarkScenario>(['S1', 'S2', 'S3']);
  const parsed = input
    .split(',')
    .map((s) => s.trim().toUpperCase() as BenchmarkScenario)
    .filter((s) => allowed.has(s));
  if (parsed.length === 0) {
    throw new Error(`Environment variable SCENARIOS must be a subset of S1,S2,S3, got "${raw}"`);
  }
  return parsed;
}

function parseApis(raw: string | undefined): BenchmarkApi[] {
  const input = raw && raw.trim().length > 0 ? raw : 'GraphQL,REST';
  const normalizedMap: Record<string, BenchmarkApi> = {
    graphql: 'GraphQL',
    rest: 'REST',
  };
  const parsed = input
    .split(',')
    .map((s) => normalizedMap[s.trim().toLowerCase()])
    .filter((s): s is BenchmarkApi => Boolean(s));
  if (parsed.length === 0) {
    throw new Error(`Environment variable APIS must be a subset of GraphQL,REST, got "${raw}"`);
  }
  return parsed;
}

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BenchmarkConfig {
  const apiBase = env.API_BASE_URL ? stripTrailingSlash(env.API_BASE_URL.trim()) : '';
  const graphqlUrl = env.GRAPHQL_URL?.trim() || (apiBase ? `${apiBase}/graphql` : '');
  const restBaseRaw = env.REST_BASE_URL?.trim() || apiBase;
  const restBaseUrl = restBaseRaw ? normalizeRestBaseUrl(restBaseRaw) : '';

  const apis = parseApis(env.APIS);
  if (apis.includes('GraphQL') && !graphqlUrl) {
    throw new Error('Missing GRAPHQL_URL (or API_BASE_URL) environment variable.');
  }
  if (apis.includes('REST') && !restBaseUrl) {
    throw new Error('Missing REST_BASE_URL (or API_BASE_URL) environment variable.');
  }

  const phaseRaw = (env.PHASE || 'warm').trim().toLowerCase();
  if (phaseRaw !== 'warm' && phaseRaw !== 'cold') {
    throw new Error(`Environment variable PHASE must be "warm" or "cold", got "${env.PHASE}"`);
  }
  const phase: BenchmarkPhase = phaseRaw;

  const defaultWarmup = phase === 'warm' ? 1 : 0;

  return {
    graphqlUrl,
    restBaseUrl,
    iterations: parsePositiveInt(env.ITERATIONS, 30, 'ITERATIONS'),
    vus: parseVus(env.VUS),
    label: (env.LABEL || 'dl-on').trim(),
    phase,
    scenarios: parseScenarios(env.SCENARIOS),
    apis,
    postId: (env.POST_ID || 'post-0001').trim(),
    postLimit: parsePositiveInt(env.POST_LIMIT, 10, 'POST_LIMIT'),
    commentLimit: parsePositiveInt(env.COMMENT_LIMIT, 10, 'COMMENT_LIMIT'),
    restFanoutConcurrency: parsePositiveInt(env.REST_FANOUT_CONCURRENCY, 1, 'REST_FANOUT_CONCURRENCY'),
    warmupRequests: parseNonNegativeInt(env.WARMUP_REQUESTS, defaultWarmup, 'WARMUP_REQUESTS'),
    timeoutMs: parsePositiveInt(env.TIMEOUT_MS, 15000, 'TIMEOUT_MS'),
    outDir: (env.OUT_DIR || path.join('evidence', 'w4')).trim(),
    append: (env.APPEND || 'false').trim().toLowerCase() === 'true',
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  isRest: boolean
): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const body = await response.text();
    const { rawBytes, dedupBytes } = isRest
      ? computeFairRestBytes(body)
      : {
          rawBytes: Buffer.byteLength(body, 'utf8'),
          dedupBytes: Buffer.byteLength(body, 'utf8'),
        };
    return {
      status: response.status,
      body,
      rawBytes,
      dedupBytes,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 0,
      body: '',
      rawBytes: 0,
      dedupBytes: 0,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function executeGraphqlTask(
  config: BenchmarkConfig,
  scenario: BenchmarkScenario
): Promise<TaskResult> {
  const { operationName, query } = BENCHMARK_GRAPHQL_QUERIES[scenario];
  const variables =
    scenario === 'S3'
      ? { id: config.postId, commentLimit: config.commentLimit }
      : { limit: config.postLimit };

  const startedAt = performance.now();
  const res = await fetchWithTimeout(
    config.graphqlUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ operationName, query, variables }),
    },
    config.timeoutMs,
    false
  );
  const latencyMs = performance.now() - startedAt;

  let error = res.error;
  if (!error && res.status >= 200 && res.status < 300 && res.body) {
    try {
      const parsed = JSON.parse(res.body) as { errors?: Array<{ message?: string }> };
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        error = parsed.errors.map((e) => e.message || 'GraphQL error').join('; ');
      }
    } catch {
      error = 'Invalid JSON response from GraphQL endpoint';
    }
  }

  return {
    status: res.status,
    requestsCount: 1,
    httpStatuses: [res.status],
    rawBytes: res.rawBytes,
    dedupBytes: res.dedupBytes,
    latencyMs,
    error,
  };
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  workerFn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await workerFn(items[idx]);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

function summarizeTaskStatus(httpStatuses: number[]): number {
  const firstNon2xx = httpStatuses.find((code) => code < 200 || code >= 300);
  return firstNon2xx ?? (httpStatuses[0] ?? 0);
}

async function executeRestTask(
  config: BenchmarkConfig,
  scenario: BenchmarkScenario
): Promise<TaskResult> {
  const startedAt = performance.now();
  const httpStatuses: number[] = [];
  let rawBytes = 0;
  let dedupBytes = 0;
  const errors: string[] = [];

  const getRest = async (route: string): Promise<HttpResult> => {
    const res = await fetchWithTimeout(
      `${config.restBaseUrl}${route}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      config.timeoutMs,
      true
    );
    httpStatuses.push(res.status);
    rawBytes += res.rawBytes;
    dedupBytes += res.dedupBytes;
    if (res.error) {
      errors.push(`${route}: ${res.error}`);
    }
    return res;
  };

  if (scenario === 'S1') {
    await getRest(`/rest/posts?limit=${config.postLimit}`);
  } else if (scenario === 'S2') {
    const postsRes = await getRest(`/rest/posts?limit=${config.postLimit}`);
    if (postsRes.status >= 200 && postsRes.status < 300 && postsRes.body) {
      try {
        const parsed = JSON.parse(postsRes.body) as {
          items?: Array<{ authorId?: string }>;
        };
        const uniqueAuthorIds = Array.from(
          new Set(
            (parsed.items ?? [])
              .map((post) => post.authorId)
              .filter((id): id is string => Boolean(id))
          )
        );
        await runWithConcurrency(uniqueAuthorIds, config.restFanoutConcurrency, (authorId) =>
          getRest(`/rest/users/${encodeURIComponent(authorId)}`)
        );
      } catch (err) {
        errors.push(`Failed to parse /rest/posts body: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } else if (scenario === 'S3') {
    const postRes = await getRest(`/rest/posts/${encodeURIComponent(config.postId)}`);
    let authorId: string | undefined;
    if (postRes.status >= 200 && postRes.status < 300 && postRes.body) {
      try {
        const parsed = JSON.parse(postRes.body) as { authorId?: string };
        authorId = parsed.authorId;
      } catch (err) {
        errors.push(`Failed to parse /rest/posts/{id} body: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const followUpRoutes: string[] = [];
    if (authorId) {
      followUpRoutes.push(`/rest/users/${encodeURIComponent(authorId)}`);
    }
    followUpRoutes.push(
      `/rest/posts/${encodeURIComponent(config.postId)}/comments?limit=${config.commentLimit}`
    );

    await runWithConcurrency(followUpRoutes, config.restFanoutConcurrency, (route) =>
      getRest(route)
    );
  }

  const latencyMs = performance.now() - startedAt;

  return {
    status: summarizeTaskStatus(httpStatuses),
    requestsCount: httpStatuses.length,
    httpStatuses,
    rawBytes,
    dedupBytes,
    latencyMs,
    error: errors.length > 0 ? errors.join('; ') : undefined,
  };
}

async function runScenarioBatch(
  config: BenchmarkConfig,
  scenario: BenchmarkScenario,
  api: BenchmarkApi,
  vu: number
): Promise<BenchmarkRecord[]> {
  const execTask = () =>
    api === 'GraphQL' ? executeGraphqlTask(config, scenario) : executeRestTask(config, scenario);

  // Warmup requests (not recorded) so warm phase excludes cold starts
  for (let w = 0; w < config.warmupRequests; w += 1) {
    await execTask();
  }

  const records: BenchmarkRecord[] = [];
  let nextIteration = 0;

  async function virtualUser(): Promise<void> {
    while (nextIteration < config.iterations) {
      const current = nextIteration;
      nextIteration += 1;
      void current;
      const result = await execTask();
      records.push({
        label: config.label,
        scenario,
        api,
        vu,
        phase: config.phase,
        status: result.status,
        requestsCount: result.requestsCount,
        httpStatuses: result.httpStatuses,
        rawBytes: result.rawBytes,
        dedupBytes: result.dedupBytes,
        latencyMs: Math.round(result.latencyMs * 100) / 100,
        timestamp: new Date().toISOString(),
        ...(result.error ? { error: result.error } : {}),
      });
    }
  }

  const workerCount = Math.min(vu, config.iterations);
  await Promise.all(Array.from({ length: workerCount }, () => virtualUser()));

  return records;
}

export async function runBenchmark(config: BenchmarkConfig): Promise<{
  newRecords: BenchmarkRecord[];
  allRecords: BenchmarkRecord[];
  summary: BenchmarkSummaryRow[];
  rawPath: string;
  csvPath: string;
  mdPath: string;
}> {
  const newRecords: BenchmarkRecord[] = [];

  for (const scenario of config.scenarios) {
    for (const api of config.apis) {
      for (const vu of config.vus) {
        console.log(
          `[benchmark] label=${config.label} phase=${config.phase} scenario=${scenario} api=${api} vu=${vu} iterations=${config.iterations}`
        );
        const batchRecords = await runScenarioBatch(config, scenario, api, vu);
        newRecords.push(...batchRecords);
      }
    }
  }

  fs.mkdirSync(config.outDir, { recursive: true });
  const rawPath = path.join(config.outDir, 'benchmark-raw.json');
  const csvPath = path.join(config.outDir, 'benchmark-summary.csv');
  const mdPath = path.join(config.outDir, 'benchmark-summary.md');

  let existingRecords: BenchmarkRecord[] = [];
  if (config.append && fs.existsSync(rawPath)) {
    const rawContent = fs.readFileSync(rawPath, 'utf8').trim();
    if (rawContent) {
      const parsed = JSON.parse(rawContent) as BenchmarkRecord[];
      if (Array.isArray(parsed)) {
        existingRecords = parsed;
      }
    }
  }

  const allRecords = [...existingRecords, ...newRecords];
  const summary = summarizeBenchmarkRecords(allRecords);

  fs.writeFileSync(rawPath, `${JSON.stringify(allRecords, null, 2)}\n`, 'utf8');
  fs.writeFileSync(csvPath, formatSummaryCsv(summary), 'utf8');
  fs.writeFileSync(mdPath, formatSummaryMarkdown(summary), 'utf8');

  console.log(`\nSaved ${allRecords.length} records to ${rawPath}`);
  console.log(`Saved summary CSV to ${csvPath}`);
  console.log(`Saved summary Markdown to ${mdPath}\n`);
  console.log(formatSummaryMarkdown(summary));

  return {
    newRecords,
    allRecords,
    summary,
    rawPath,
    csvPath,
    mdPath,
  };
}

async function main(): Promise<void> {
  const config = loadConfigFromEnv();
  await runBenchmark(config);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Benchmark failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
