export type BenchmarkScenario = 'S1' | 'S2' | 'S3';
export type BenchmarkApi = 'GraphQL' | 'REST';
export type BenchmarkPhase = 'cold' | 'warm';

export interface BenchmarkRecord {
  label: string;
  scenario: BenchmarkScenario;
  api: BenchmarkApi;
  vu: number;
  phase: BenchmarkPhase;
  status: number;
  requestsCount: number;
  httpStatuses: number[];
  rawBytes: number;
  dedupBytes: number;
  latencyMs: number;
  timestamp: string;
  error?: string;
}

export interface BenchmarkSummaryRow {
  label: string;
  scenario: BenchmarkScenario;
  api: BenchmarkApi;
  vus: number;
  requestsPerTask: number;
  avgRawBytes: number;
  avgFairBytes: number;
  p50Ms: number | null;
  p95Ms: number | null;
  meanMs: number | null;
  coldStartMs: number | null;
  non2xxRate: string;
  totalTasks: number;
  non2xxTasks: number;
}

export interface LambdaCostEstimate {
  memoryMb: number;
  avgDurationMs: number;
  requestsPerTask: number;
  gbSecondsPerMillion: number;
  computeCostPerMillionUsd: number;
  requestCostPerMillionUsd: number;
  totalCostPerMillionUsd: number;
}

/**
 * AWS Lambda ARM64 (Graviton2) us-east-1 on-demand pricing (excluding free tier):
 * - Compute: $0.0000133334 per GB-second (billed in 1 ms increments)
 * - Requests: $0.20 per 1,000,000 invocations
 */
export const AWS_LAMBDA_ARM64_GB_SEC_PRICE_USD = 0.0000133334;
export const AWS_LAMBDA_REQUEST_PER_MILLION_USD = 0.2;

/**
 * Exact GraphQL queries for the 3 Week 4 benchmark scenarios.
 * All queries are verified <= depth 5 (compatible with depthLimit(5)):
 * - S1: depth 3 (posts -> edges -> node -> id/title)
 * - S2: depth 4 (posts -> edges -> node -> author -> id/name)
 * - S3: depth 5 (post -> comments -> edges -> node -> author -> id/name)
 */
export const BENCHMARK_GRAPHQL_QUERIES: Record<
  BenchmarkScenario,
  { operationName: string; query: string }
> = {
  S1: {
    operationName: 'S1SimpleFeed',
    query: `
      query S1SimpleFeed($limit: Int!) {
        posts(limit: $limit) {
          edges {
            node {
              id
              title
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `.trim(),
  },
  S2: {
    operationName: 'S2FeedWithAuthors',
    query: `
      query S2FeedWithAuthors($limit: Int!) {
        posts(limit: $limit) {
          edges {
            node {
              id
              title
              author {
                id
                name
              }
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `.trim(),
  },
  S3: {
    operationName: 'S3PostDetailWithComments',
    query: `
      query S3PostDetailWithComments($id: ID!, $commentLimit: Int!) {
        post(id: $id) {
          id
          title
          author {
            id
            name
          }
          comments(limit: $commentLimit) {
            edges {
              node {
                id
                content
                author {
                  id
                  name
                }
              }
            }
          }
        }
      }
    `.trim(),
  },
};

/**
 * Computes the p-th percentile (0 <= p <= 100) using linear interpolation (R-7 / Excel PERCENTILE.INC).
 * Returns null for an empty input array.
 */
export function computePercentile(values: number[], percentile: number): number | null {
  if (values.length === 0) {
    return null;
  }
  if (percentile < 0 || percentile > 100) {
    throw new RangeError(`Percentile must be between 0 and 100, got ${percentile}`);
  }
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) {
    return sorted[0];
  }
  const index = (percentile / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) {
    return sorted[lower];
  }
  const weight = index - lower;
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

export function computeMean(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sum = values.reduce((acc, v) => acc + v, 0);
  return sum / values.length;
}

/**
 * Calculates fair (deduplicated) byte size for a REST JSON payload.
 *
 * In `src/rest/handler.ts`, list endpoints (`/rest/posts` and `/rest/posts/{id}/comments`)
 * return both `items` and `edges` (duplicating post/comment data ~2x).
 * For a fair payload comparison against GraphQL, `dedupBytes` strips the redundant `edges`
 * copy and measures `{ items, pageInfo }` (plus `postId` when present).
 * For non-list endpoints (single post or user), `dedupBytes` equals `rawBytes`.
 */
export function computeFairRestBytes(rawBody: string): { rawBytes: number; dedupBytes: number } {
  const rawBytes = Buffer.byteLength(rawBody, 'utf8');
  if (!rawBody) {
    return { rawBytes: 0, dedupBytes: 0 };
  }

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray(parsed.items) &&
      Array.isArray(parsed.edges)
    ) {
      const fairPayload: Record<string, unknown> = {};
      if (parsed.postId !== undefined) {
        fairPayload.postId = parsed.postId;
      }
      fairPayload.items = parsed.items;
      if (parsed.pageInfo !== undefined) {
        fairPayload.pageInfo = parsed.pageInfo;
      }
      const dedupBytes = Buffer.byteLength(JSON.stringify(fairPayload), 'utf8');
      return { rawBytes, dedupBytes };
    }
  } catch {
    // Non-JSON error body (e.g., API Gateway text error): keep rawBytes
  }

  return { rawBytes, dedupBytes: rawBytes };
}

/**
 * Formats non-2xx rate with exact HTTP status code breakdown (e.g., "10.0% (429:2, 503:1)").
 * Tracks every non-2xx HTTP status observed rather than filtering only 429.
 */
export function formatNon2xxRate(records: BenchmarkRecord[]): {
  non2xxTasks: number;
  formatted: string;
} {
  if (records.length === 0) {
    return { non2xxTasks: 0, formatted: '0.0%' };
  }

  const statusCounts = new Map<number, number>();
  let non2xxTasks = 0;

  for (const rec of records) {
    const failedStatuses = rec.httpStatuses.filter((code) => code < 200 || code >= 300);
    if (failedStatuses.length > 0 || rec.status < 200 || rec.status >= 300) {
      non2xxTasks += 1;
      const codesToRecord = failedStatuses.length > 0 ? failedStatuses : [rec.status];
      for (const code of codesToRecord) {
        statusCounts.set(code, (statusCounts.get(code) ?? 0) + 1);
      }
    }
  }

  const pct = ((non2xxTasks / records.length) * 100).toFixed(1);
  if (non2xxTasks === 0) {
    return { non2xxTasks: 0, formatted: '0.0%' };
  }

  const breakdown = [...statusCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([code, count]) => `${code}:${count}`)
    .join(', ');

  return {
    non2xxTasks,
    formatted: `${pct}% (${breakdown})`,
  };
}

function round(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

const SCENARIO_ORDER: Record<BenchmarkScenario, number> = { S1: 1, S2: 2, S3: 3 };
const API_ORDER: Record<BenchmarkApi, number> = { GraphQL: 1, REST: 2 };

/**
 * Aggregates raw benchmark records into summary rows grouped by (label, scenario, api, vu).
 * Warm records drive p50/p95/mean latency; cold records populate Cold Start (ms).
 * If a group only has cold records, p50/p95/mean remain null (formatted as "N/A").
 */
export function summarizeBenchmarkRecords(records: BenchmarkRecord[]): BenchmarkSummaryRow[] {
  const groups = new Map<string, BenchmarkRecord[]>();

  for (const record of records) {
    const key = `${record.label}||${record.scenario}||${record.api}||${record.vu}`;
    const bucket = groups.get(key);
    if (bucket) {
      bucket.push(record);
    } else {
      groups.set(key, [record]);
    }
  }

  const rows: BenchmarkSummaryRow[] = [];

  for (const bucket of groups.values()) {
    const first = bucket[0];
    const warmRecords = bucket.filter((r) => r.phase === 'warm');
    const coldRecords = bucket.filter((r) => r.phase === 'cold');

    const okWarm = warmRecords.filter((r) => r.status >= 200 && r.status < 300);
    const latencySource = okWarm.length > 0 ? okWarm : warmRecords;
    const warmLatencies = latencySource.map((r) => r.latencyMs);

    const okCold = coldRecords.filter((r) => r.status >= 200 && r.status < 300);
    const coldSource = okCold.length > 0 ? okCold : coldRecords;
    const coldLatencies = coldSource.map((r) => r.latencyMs);

    // Payload & request count averages are taken from successful records (falling back to all records)
    const okAll = bucket.filter((r) => r.status >= 200 && r.status < 300);
    const metricSource = okAll.length > 0 ? okAll : bucket;

    const avgRequests = computeMean(metricSource.map((r) => r.requestsCount)) ?? 0;
    const avgRawBytes = computeMean(metricSource.map((r) => r.rawBytes)) ?? 0;
    const avgFairBytes = computeMean(metricSource.map((r) => r.dedupBytes)) ?? 0;

    const p50 = computePercentile(warmLatencies, 50);
    const p95 = computePercentile(warmLatencies, 95);
    const mean = computeMean(warmLatencies);
    const coldMean = computeMean(coldLatencies);

    const { non2xxTasks, formatted: non2xxRate } = formatNon2xxRate(bucket);

    rows.push({
      label: first.label,
      scenario: first.scenario,
      api: first.api,
      vus: first.vu,
      requestsPerTask: round(avgRequests, 2),
      avgRawBytes: Math.round(avgRawBytes),
      avgFairBytes: Math.round(avgFairBytes),
      p50Ms: p50 === null ? null : round(p50, 1),
      p95Ms: p95 === null ? null : round(p95, 1),
      meanMs: mean === null ? null : round(mean, 1),
      coldStartMs: coldMean === null ? null : round(coldMean, 1),
      non2xxRate,
      totalTasks: bucket.length,
      non2xxTasks,
    });
  }

  return rows.sort((a, b) => {
    if (a.label !== b.label) return a.label.localeCompare(b.label);
    if (a.scenario !== b.scenario) return SCENARIO_ORDER[a.scenario] - SCENARIO_ORDER[b.scenario];
    if (a.vus !== b.vus) return a.vus - b.vus;
    return API_ORDER[a.api] - API_ORDER[b.api];
  });
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatOptionalNumber(value: number | null, fallback = ''): string {
  return value === null ? fallback : value.toFixed(1);
}

export const SUMMARY_HEADERS = [
  'Label',
  'Scenario',
  'API',
  'VUs',
  'Requests/Task',
  'Avg Raw Bytes',
  'Avg Fair Bytes',
  'p50 (ms)',
  'p95 (ms)',
  'Mean (ms)',
  'Cold Start (ms)',
  'Non-2xx Rate (by status)',
] as const;

export function formatSummaryCsv(rows: BenchmarkSummaryRow[]): string {
  const lines: string[] = [SUMMARY_HEADERS.map(escapeCsvCell).join(',')];

  for (const row of rows) {
    const cells = [
      row.label,
      row.scenario,
      row.api,
      row.vus,
      row.requestsPerTask,
      row.avgRawBytes,
      row.avgFairBytes,
      formatOptionalNumber(row.p50Ms, ''),
      formatOptionalNumber(row.p95Ms, ''),
      formatOptionalNumber(row.meanMs, ''),
      formatOptionalNumber(row.coldStartMs, ''),
      row.non2xxRate,
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }

  return `${lines.join('\n')}\n`;
}

export function formatSummaryMarkdown(rows: BenchmarkSummaryRow[]): string {
  const headerLine = `| ${SUMMARY_HEADERS.join(' | ')} |`;
  const separatorLine = `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |`;

  const bodyLines = rows.map((row) => {
    const cells = [
      row.label,
      row.scenario,
      row.api,
      String(row.vus),
      String(row.requestsPerTask),
      String(row.avgRawBytes),
      String(row.avgFairBytes),
      formatOptionalNumber(row.p50Ms, 'N/A'),
      formatOptionalNumber(row.p95Ms, 'N/A'),
      formatOptionalNumber(row.meanMs, 'N/A'),
      formatOptionalNumber(row.coldStartMs, 'N/A'),
      row.non2xxRate,
    ];
    return `| ${cells.join(' | ')} |`;
  });

  return [
    '# Week 4 Benchmark Summary (Client Measurements)',
    '',
    headerLine,
    separatorLine,
    ...bodyLines,
    '',
  ].join('\n');
}

/**
 * Estimates AWS Lambda ARM64 (us-east-1) compute and request cost per 1,000,000 tasks.
 *
 * For multi-request REST tasks (e.g. S2 = 11 Lambda invocations per task), `avgDurationMs`
 * represents the total Lambda execution time across the task (or per-invocation duration * requestsPerTask),
 * while `requestsPerTask` scales the per-invocation request fee ($0.20 / 1M invocations).
 */
export function computeLambdaArm64Cost(
  memoryMb: number,
  avgDurationMs: number,
  requestsPerTask = 1
): LambdaCostEstimate {
  if (memoryMb <= 0) {
    throw new RangeError(`memoryMb must be positive, got ${memoryMb}`);
  }
  if (avgDurationMs < 0) {
    throw new RangeError(`avgDurationMs must be non-negative, got ${avgDurationMs}`);
  }
  if (requestsPerTask <= 0) {
    throw new RangeError(`requestsPerTask must be positive, got ${requestsPerTask}`);
  }

  // AWS Lambda bills duration rounded up to the nearest 1 ms
  const billedMs = Math.max(1, Math.ceil(avgDurationMs));
  const memoryGb = memoryMb / 1024;
  const gbSecondsPerTask = memoryGb * (billedMs / 1000);
  const gbSecondsPerMillion = gbSecondsPerTask * 1_000_000;

  const computeCostPerMillionUsd = gbSecondsPerMillion * AWS_LAMBDA_ARM64_GB_SEC_PRICE_USD;
  const requestCostPerMillionUsd = requestsPerTask * AWS_LAMBDA_REQUEST_PER_MILLION_USD;
  const totalCostPerMillionUsd = computeCostPerMillionUsd + requestCostPerMillionUsd;

  return {
    memoryMb,
    avgDurationMs: round(avgDurationMs, 2),
    requestsPerTask,
    gbSecondsPerMillion: round(gbSecondsPerMillion, 2),
    computeCostPerMillionUsd: round(computeCostPerMillionUsd, 4),
    requestCostPerMillionUsd: round(requestCostPerMillionUsd, 4),
    totalCostPerMillionUsd: round(totalCostPerMillionUsd, 4),
  };
}
