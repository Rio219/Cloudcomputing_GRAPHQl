import { ApolloServer } from '@apollo/server';
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from '@apollo/server/plugin/landingPage/default';
import {
  handlers,
  startServerAndCreateLambdaHandler,
} from '@as-integrations/aws-lambda';
import depthLimit from 'graphql-depth-limit';
import { createRepository } from '../db/repo';
import { verifyBearerToken } from '../lib/auth';
import { createLoaders } from './loaders';
import { resolvers, type GraphQLContext } from './resolvers';
import { typeDefs } from './schema';

const isProd = process.env.STAGE === 'prod';

const server = new ApolloServer<GraphQLContext>({
  typeDefs,
  resolvers,
  introspection: !isProd,
  validationRules: [depthLimit(5)],
  plugins: [
    isProd
      ? ApolloServerPluginLandingPageProductionDefault({ footer: false })
      : ApolloServerPluginLandingPageLocalDefault({ embed: true }),
  ],
});

export const handler = startServerAndCreateLambdaHandler(
  server,
  handlers.createAPIGatewayProxyEventV2RequestHandler(),
  {
    context: async ({ event }) => {
      const repo = createRepository();
      const loaders = createLoaders(repo);
      const authHeader =
        event.headers?.authorization ?? event.headers?.Authorization;
      const userId = await verifyBearerToken(authHeader);
      return { repo, loaders, userId };
    },
  }
);
