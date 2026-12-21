export const EMF_NAMESPACE = 'BlogGraphQL/API';

export type ApiType = 'GraphQL' | 'REST';

export interface EmfMetricInput {
  operationName: string;
  apiType: ApiType;
  dataLoaderEnabled: boolean;
  latencyMs: number;
  dynamoDbCalls: number;
  timestamp?: number;
  extra?: Record<string, unknown>;
}

export interface EmfLogPayload {
  _aws: {
    Timestamp: number;
    CloudWatchMetrics: Array<{
      Namespace: string;
      Dimensions: string[][];
      Metrics: Array<{
        Name: string;
        Unit: string;
      }>;
    }>;
  };
  OperationName: string;
  ApiType: ApiType;
  DataLoaderEnabled: 'true' | 'false';
  LatencyMs: number;
  DynamoDBCalls: number;
  [key: string]: unknown;
}

export function isDataLoaderEnabled(): boolean {
  return process.env.DATALOADER_ENABLED !== 'false';
}

function stripGraphqlComments(query: string): string {
  return query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\r\n])*"|#[^\r\n]*/g, (match) =>
    match.startsWith('#') ? '' : match
  );
}

/**
 * Infers a stable GraphQL operation name for EMF dimensions even for anonymous queries.
 */
export function inferGraphqlOperationName(
  query?: string,
  explicitOperationName?: string | null
): string {
  if (explicitOperationName && explicitOperationName.trim().length > 0) {
    return explicitOperationName.trim();
  }
  if (!query) {
    return 'Anonymous';
  }
  const cleanedQuery = stripGraphqlComments(query);
  const namedOp = /\b(?:query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(cleanedQuery);
  if (namedOp?.[1]) {
    return namedOp[1];
  }
  const firstField = /\{\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(cleanedQuery);
  if (firstField?.[1]) {
    return firstField[1];
  }
  return 'Anonymous';
}

/**
 * Builds a CloudWatch Embedded Metric Format (EMF) JSON payload for stdout logging.
 * Namespace: BlogGraphQL/API
 * Metrics: LatencyMs (Milliseconds), DynamoDBCalls (Count)
 * Dimensions: OperationName, ApiType (GraphQL | REST), DataLoaderEnabled (true | false)
 */
export function buildEmfLog(input: EmfMetricInput): EmfLogPayload {
  const timestamp = input.timestamp ?? Date.now();
  const dataLoaderValue: 'true' | 'false' = input.dataLoaderEnabled ? 'true' : 'false';

  return {
    ...(input.extra ?? {}),
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Namespace: EMF_NAMESPACE,
          Dimensions: [
            ['OperationName', 'ApiType', 'DataLoaderEnabled'],
            ['ApiType', 'DataLoaderEnabled'],
          ],
          Metrics: [
            { Name: 'LatencyMs', Unit: 'Milliseconds' },
            { Name: 'DynamoDBCalls', Unit: 'Count' },
          ],
        },
      ],
    },
    OperationName: input.operationName,
    ApiType: input.apiType,
    DataLoaderEnabled: dataLoaderValue,
    LatencyMs: Math.max(0, input.latencyMs),
    DynamoDBCalls: Math.max(0, input.dynamoDbCalls),
  };
}

/**
 * Emits a CloudWatch EMF log entry to stdout so CloudWatch automatically extracts custom metrics.
 */
export function emitEmfMetric(input: EmfMetricInput): EmfLogPayload {
  const payload = buildEmfLog(input);
  console.log(JSON.stringify(payload));
  return payload;
}
