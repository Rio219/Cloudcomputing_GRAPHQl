import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { DescribeTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const region = process.env.AWS_REGION || 'us-east-1';
const tableName = process.env.TABLE_NAME || '';
const jwtSecretParam = process.env.JWT_SECRET_PARAM || '/blog/jwt-secret';
const stage = process.env.STAGE || 'dev';

const ddb = new DynamoDBClient({ region });
const ssm = new SSMClient({ region });

export const handler = async (
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> => {
  const startedAt = Date.now();
  const path = event.rawPath || '/';
  const method = event.requestContext?.http?.method || 'GET';

  let dynamoStatus = 'UNKNOWN';
  let ssmSecretConfigured = false;

  try {
    const desc = await ddb.send(new DescribeTableCommand({ TableName: tableName }));
    dynamoStatus = desc.Table?.TableStatus || 'ACTIVE';
  } catch (err) {
    dynamoStatus = `ERROR: ${(err as Error).message}`;
  }

  try {
    const param = await ssm.send(
      new GetParameterCommand({ Name: jwtSecretParam, WithDecryption: true })
    );
    ssmSecretConfigured = Boolean(param.Parameter?.Value);
  } catch {
    ssmSecretConfigured = false;
  }

  const durationMs = Date.now() - startedAt;

  // Structured JSON log for CloudWatch Logs Insights
  console.log(
    JSON.stringify({
      level: 'INFO',
      event: 'foundation_smoke_check',
      stage,
      region,
      method,
      path,
      tableName,
      dynamoStatus,
      ssmSecretConfigured,
      durationMs,
      timestamp: new Date().toISOString(),
    })
  );

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'ok',
      phase: 'week1-foundation',
      message: 'Serverless GraphQL Blog API foundation is live on AWS Learner Lab!',
      region,
      stage,
      method,
      path,
      tableName,
      dynamoStatus,
      ssmSecretConfigured,
      durationMs,
      timestamp: new Date().toISOString(),
    }),
  };
};
