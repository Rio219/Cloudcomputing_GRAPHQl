import type {
  AddCommentInput,
  BlogRepository,
  Comment,
  CreatePostInput,
  PaginationOptions,
  Post,
  UpdatePostInput,
  User,
} from '../../db/repo';
import type { GraphQLLoaders } from '../loaders';

import { GraphQLError } from 'graphql';
import { requireUserId } from '../../lib/auth';

export interface GraphQLContext {
  repo: BlogRepository;
  loaders: GraphQLLoaders;
  userId?: string | null;
  startedAt?: number;
  getDynamoCalls?: () => number;
}

export const resolvers = {
  Query: {
    post: (_: unknown, args: { id: string }, ctx: GraphQLContext) =>
      ctx.repo.getPostById(args.id),

    posts: (_: unknown, args: PaginationOptions, ctx: GraphQLContext) =>
      ctx.repo.listPosts({ limit: args.limit, cursor: args.cursor }),

    user: (_: unknown, args: { id: string }, ctx: GraphQLContext) =>
      ctx.repo.getUserById(args.id),
  },

  Mutation: {
    createPost: (_: unknown, args: { input: CreatePostInput }, ctx: GraphQLContext) => {
      const userId = requireUserId(ctx.userId);
      return ctx.repo.createPost({ ...args.input, authorId: userId });
    },

    updatePost: async (
      _: unknown,
      args: { id: string; input: UpdatePostInput },
      ctx: GraphQLContext
    ) => {
      const userId = requireUserId(ctx.userId);
      const existing = await ctx.repo.getPostById(args.id);
      if (existing && existing.authorId !== userId) {
        throw new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN' } });
      }
      return ctx.repo.updatePost(args.id, args.input);
    },

    deletePost: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      const userId = requireUserId(ctx.userId);
      const existing = await ctx.repo.getPostById(args.id);
      if (existing && existing.authorId !== userId) {
        throw new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN' } });
      }
      return ctx.repo.deletePost(args.id);
    },

    addComment: (_: unknown, args: { input: AddCommentInput }, ctx: GraphQLContext) => {
      const userId = requireUserId(ctx.userId);
      return ctx.repo.addComment({ ...args.input, authorId: userId });
    },
  },

  Post: {
    author: (post: Post, _: unknown, ctx: GraphQLContext) =>
      ctx.loaders.user.load(post.authorId),

    comments: (post: Post, args: PaginationOptions, ctx: GraphQLContext) =>
      ctx.repo.listCommentsByPost(post.id, { limit: args.limit, cursor: args.cursor }),
  },

  Comment: {
    author: (comment: Comment, _: unknown, ctx: GraphQLContext) =>
      ctx.loaders.user.load(comment.authorId),
  },

  User: {
    posts: (user: User, args: PaginationOptions, ctx: GraphQLContext) =>
      ctx.repo.listPostsByAuthor(user.id, { limit: args.limit, cursor: args.cursor }),
  },
};
