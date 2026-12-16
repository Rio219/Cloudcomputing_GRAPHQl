import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export interface DynamoClientOptions {
  region?: string;
  endpoint?: string;
}

export function getTableName(): string {
  return process.env.TABLE_NAME || 'blog-table-dev-24110338';
}

/**
 * Creates a DynamoDBDocumentClient configured for either AWS DynamoDB
 * or DynamoDB Local (when DYNAMODB_ENDPOINT / options.endpoint is provided).
 */
export function createDynamoClient(options: DynamoClientOptions = {}): DynamoDBDocumentClient {
  const region = options.region || process.env.AWS_REGION || 'us-east-1';
  const endpoint = options.endpoint || process.env.DYNAMODB_ENDPOINT;

  const clientConfig: DynamoDBClientConfig = { region };

  if (endpoint) {
    clientConfig.endpoint = endpoint;
    // Provide local dummy credentials if AWS credentials are not set in env
    if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
      clientConfig.credentials = {
        accessKeyId: 'local',
        secretAccessKey: 'local',
      };
    }
  }

  const rawClient = new DynamoDBClient(clientConfig);

  return DynamoDBDocumentClient.from(rawClient, {
    marshallOptions: {
      removeUndefinedValues: true,
      convertEmptyValues: false,
    },
    unmarshallOptions: {
      wrapNumbers: false,
    },
  });
}

export const docClient: DynamoDBDocumentClient = createDynamoClient();
