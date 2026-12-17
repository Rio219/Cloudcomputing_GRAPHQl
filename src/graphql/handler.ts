import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApolloServer } from '@apollo/server';
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from '@apollo/server/plugin/landingPage/default';
import {
  handlers,
  startServerAndCreateLambdaHandler,
} from '@as-integrations/aws-lambda';
import { createRepository } from '../db/repo';
import { createLoaders } from './loaders';
import { resolvers, type GraphQLContext } from './resolvers';

const typeDefs = readFileSync(join(__dirname, 'schema.graphql'), 'utf8');
const isProd = process.env.STAGE === 'prod';

const server = new ApolloServer<GraphQLContext>({
  typeDefs,
  resolvers,
  introspection: !isProd,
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
    context: async () => {
      const repo = createRepository();
      const loaders = createLoaders(repo);
      return { repo, loaders };
    },
  }
);
