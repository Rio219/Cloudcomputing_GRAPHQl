import { ApolloServer, type ApolloServerPlugin } from '@apollo/server';
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from '@apollo/server/plugin/landingPage/default';
import {
  handlers,
  startServerAndCreateLambdaHandler,
} from '@as-integrations/aws-lambda';
import depthLimit from 'graphql-depth-limit';
import { createRepository, type BlogRepositoryOptions } from '../db/repo';
import { verifyBearerToken } from '../lib/auth';
import {
  emitEmfMetric,
  inferGraphqlOperationName,
  isDataLoaderEnabled,
} from '../lib/emf';
import { createLoaders } from './loaders';
import { resolvers, type GraphQLContext } from './resolvers';
import { typeDefs } from './schema';

const isProd = process.env.STAGE === 'prod';

export function createEmfMetricsPlugin(): ApolloServerPlugin<GraphQLContext> {
  return {
    async requestDidStart() {
      const requestStartedAt = Date.now();
      return {
        async willSendResponse(requestContext) {
          const ctx = requestContext.contextValue;
          const operationName = inferGraphqlOperationName(
            requestContext.request.query,
            requestContext.operationName ?? requestContext.request.operationName
          );
          const startedAt = ctx?.startedAt ?? requestStartedAt;
          const latencyMs = Date.now() - startedAt;
          const dynamoDbCalls = ctx?.getDynamoCalls ? ctx.getDynamoCalls() : 0;

          emitEmfMetric({
            operationName,
            apiType: 'GraphQL',
            dataLoaderEnabled: isDataLoaderEnabled(),
            latencyMs,
            dynamoDbCalls,
            extra: {
              level: 'INFO',
              event: 'graphql_request',
              stage: process.env.STAGE || 'dev',
              hasErrors: Boolean(requestContext.errors && requestContext.errors.length > 0),
              timestamp: new Date().toISOString(),
            },
          });
        },
      };
    },
  };
}

export function createGraphqlServer(): ApolloServer<GraphQLContext> {
  return new ApolloServer<GraphQLContext>({
    typeDefs,
    resolvers,
    introspection: !isProd,
    validationRules: [depthLimit(5)],
    plugins: [
      createEmfMetricsPlugin(),
      isProd
        ? ApolloServerPluginLandingPageProductionDefault({ footer: false })
        : ApolloServerPluginLandingPageLocalDefault({ embed: true }),
    ],
  });
}

export async function createGraphqlContext(options?: {
  authHeader?: string;
  repoOptions?: BlogRepositoryOptions;
}): Promise<GraphQLContext> {
  const startedAt = Date.now();
  let dynamoCalls = 0;

  const repo = createRepository({
    ...(options?.repoOptions ?? {}),
    onDynamoCall: (operation: string) => {
      dynamoCalls += 1;
      options?.repoOptions?.onDynamoCall?.(operation);
    },
  });
  const loaders = createLoaders(repo);
  const userId = await verifyBearerToken(options?.authHeader);

  return {
    repo,
    loaders,
    userId,
    startedAt,
    getDynamoCalls: () => dynamoCalls,
  };
}

export const server = createGraphqlServer();

export const handler = startServerAndCreateLambdaHandler(
  server,
  handlers.createAPIGatewayProxyEventV2RequestHandler(),
  {
    context: async ({ event }) => {
      const authHeader =
        event.headers?.authorization ?? event.headers?.Authorization;
      return createGraphqlContext({ authHeader });
    },
  }
);
