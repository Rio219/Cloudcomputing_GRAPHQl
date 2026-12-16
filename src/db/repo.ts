import { randomUUID } from 'node:crypto';
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { docClient as defaultDocClient, getTableName } from './client';
import {
  buildConnection,
  decodeCursor,
  normalizeLimit,
  type Connection,
} from '../lib/pagination';

export const GSI1_INDEX_NAME = 'GSI1';
export const MAX_BATCH_GET_KEYS = 100;
const MAX_UNPROCESSED_RETRIES = 5;

// ---------------------------------------------------------------------------
// Domain Models
// ---------------------------------------------------------------------------

export interface User {
  id: string;
  email: string;
  name: string;
  bio?: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

export interface Post {
  id: string;
  title: string;
  content: string;
  authorId: string;
  tags: string[];
  published: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Comment {
  id: string;
  postId: string;
  authorId: string;
  content: string;
  createdAt: string;
}

export interface CreateUserInput {
  id?: string;
  email: string;
  name: string;
  bio?: string;
  role?: 'USER' | 'ADMIN';
  createdAt?: string;
}

export interface CreatePostInput {
  id?: string;
  title: string;
  content: string;
  authorId: string;
  tags?: string[];
  published?: boolean;
  createdAt?: string;
}

export interface UpdatePostInput {
  title?: string;
  content?: string;
  tags?: string[];
  published?: boolean;
}

export interface AddCommentInput {
  id?: string;
  postId: string;
  authorId: string;
  content: string;
  createdAt?: string;
}

export interface PaginationOptions {
  limit?: number;
  cursor?: string;
}

export interface BlogRepositoryOptions {
  client?: DynamoDBDocumentClient;
  tableName?: string;
  onDynamoCall?: (operation: string) => void;
}

// ---------------------------------------------------------------------------
// Single-Table Key Builders (matches docs/design.md)
// ---------------------------------------------------------------------------

export function userPrimaryKey(id: string) {
  return { PK: `USER#${id}`, SK: 'PROFILE' };
}

export function userItemKeys(id: string, email: string) {
  return {
    ...userPrimaryKey(id),
    GSI1PK: `EMAIL#${email.toLowerCase()}`,
    GSI1SK: 'USER',
  };
}

export function postPrimaryKey(id: string) {
  return { PK: `POST#${id}`, SK: 'META' };
}

export function postItemKeys(id: string, createdAt: string) {
  return {
    ...postPrimaryKey(id),
    GSI1PK: 'POSTS',
    GSI1SK: createdAt,
  };
}

export function commentPrimaryKey(postId: string, createdAt: string, id: string) {
  return {
    PK: `POST#${postId}`,
    SK: `COMMENT#${createdAt}#${id}`,
  };
}

export function commentItemKeys(postId: string, authorId: string, createdAt: string, id: string) {
  return {
    ...commentPrimaryKey(postId, createdAt, id),
    GSI1PK: `AUTHOR#${authorId}`,
    GSI1SK: createdAt,
  };
}

// ---------------------------------------------------------------------------
// Internal DynamoDB Record Mappers
// ---------------------------------------------------------------------------

function toUser(item: Record<string, unknown>): User {
  return {
    id: String(item.id),
    email: String(item.email),
    name: String(item.name),
    ...(item.bio !== undefined ? { bio: String(item.bio) } : {}),
    role: item.role === 'ADMIN' ? 'ADMIN' : 'USER',
    createdAt: String(item.createdAt),
  };
}

function toPost(item: Record<string, unknown>): Post {
  return {
    id: String(item.id),
    title: String(item.title),
    content: String(item.content),
    authorId: String(item.authorId),
    tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
    published: Boolean(item.published),
    createdAt: String(item.createdAt),
    updatedAt: String(item.updatedAt || item.createdAt),
  };
}

function toComment(item: Record<string, unknown>): Comment {
  return {
    id: String(item.id),
    postId: String(item.postId),
    authorId: String(item.authorId),
    content: String(item.content),
    createdAt: String(item.createdAt),
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// Shared Data Layer Repository
// ---------------------------------------------------------------------------

export class BlogRepository {
  private readonly client: DynamoDBDocumentClient;
  private readonly tableName: string;
  private readonly onDynamoCall?: (operation: string) => void;

  constructor(options: BlogRepositoryOptions = {}) {
    this.client = options.client ?? defaultDocClient;
    this.tableName = options.tableName ?? getTableName();
    this.onDynamoCall = options.onDynamoCall;
  }

  private track(operation: string): void {
    this.onDynamoCall?.(operation);
  }

  // ---- Users ----

  async getUserById(id: string): Promise<User | null> {
    this.track('GetItem:User');
    const res = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: userPrimaryKey(id),
      })
    );
    return res.Item ? toUser(res.Item) : null;
  }

  async getUserByEmail(email: string): Promise<User | null> {
    this.track('Query:UserByEmail');
    const res = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI1_INDEX_NAME,
        KeyConditionExpression: 'GSI1PK = :pk AND GSI1SK = :sk',
        ExpressionAttributeValues: {
          ':pk': `EMAIL#${email.toLowerCase()}`,
          ':sk': 'USER',
        },
        Limit: 1,
      })
    );
    const first = res.Items?.[0];
    return first ? toUser(first) : null;
  }

  /**
   * Batch-fetches users by IDs, automatically deduplicating and chunking
   * into batches of <= 100 keys for DynamoDB BatchGetItem.
   */
  async batchGetUsers(ids: string[]): Promise<Map<string, User>> {
    const result = new Map<string, User>();
    const uniqueIds = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.length > 0)));
    if (uniqueIds.length === 0) {
      return result;
    }

    const chunks = chunkArray(uniqueIds, MAX_BATCH_GET_KEYS);

    for (const chunk of chunks) {
      let keysToFetch: Record<string, unknown>[] = chunk.map((id) => userPrimaryKey(id));
      let attempt = 0;

      while (keysToFetch.length > 0) {
        this.track('BatchGetItem:Users');
        const res = await this.client.send(
          new BatchGetCommand({
            RequestItems: {
              [this.tableName]: {
                Keys: keysToFetch,
              },
            },
          })
        );

        const items = res.Responses?.[this.tableName] ?? [];
        for (const item of items) {
          const user = toUser(item);
          result.set(user.id, user);
        }

        const unprocessed = res.UnprocessedKeys?.[this.tableName]?.Keys ?? [];
        if (unprocessed.length === 0) {
          break;
        }

        attempt += 1;
        if (attempt >= MAX_UNPROCESSED_RETRIES) {
          throw new Error(`DynamoDB BatchGetItem exceeded max retries with ${unprocessed.length} unprocessed keys`);
        }

        keysToFetch = unprocessed;
        await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
      }
    }

    return result;
  }

  async createUser(input: CreateUserInput): Promise<User> {
    const id = input.id || randomUUID();
    const createdAt = input.createdAt || new Date().toISOString();
    const user: User = {
      id,
      email: input.email.toLowerCase(),
      name: input.name,
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      role: input.role ?? 'USER',
      createdAt,
    };

    this.track('PutItem:User');
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...userItemKeys(user.id, user.email),
          entityType: 'USER',
          ...user,
        },
      })
    );

    return user;
  }

  // ---- Posts ----

  async getPostById(id: string): Promise<Post | null> {
    this.track('GetItem:Post');
    const res = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: postPrimaryKey(id),
      })
    );
    return res.Item ? toPost(res.Item) : null;
  }

  async listPosts(options: PaginationOptions = {}): Promise<Connection<Post>> {
    const limit = normalizeLimit(options.limit);
    const exclusiveStartKey = options.cursor ? decodeCursor(options.cursor) : undefined;

    this.track('Query:ListPosts');
    const res = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI1_INDEX_NAME,
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: {
          ':pk': 'POSTS',
        },
        ScanIndexForward: false, // newest posts first
        Limit: limit,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );

    const posts = (res.Items ?? []).map(toPost);
    return buildConnection(
      posts,
      (post) => postItemKeys(post.id, post.createdAt),
      res.LastEvaluatedKey
    );
  }

  async listPostsByAuthor(
    authorId: string,
    options: PaginationOptions = {}
  ): Promise<Connection<Post>> {
    const limit = normalizeLimit(options.limit);
    let exclusiveStartKey = options.cursor ? decodeCursor(options.cursor) : undefined;
    const collected: Post[] = [];
    let lastEvaluatedKey: Record<string, unknown> | undefined;

    do {
      this.track('Query:ListPostsByAuthor');
      const res = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: GSI1_INDEX_NAME,
          KeyConditionExpression: 'GSI1PK = :pk',
          FilterExpression: 'authorId = :authorId',
          ExpressionAttributeValues: {
            ':pk': 'POSTS',
            ':authorId': authorId,
          },
          ScanIndexForward: false,
          Limit: limit,
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        })
      );

      for (const item of res.Items ?? []) {
        collected.push(toPost(item));
        if (collected.length >= limit) {
          break;
        }
      }

      lastEvaluatedKey = res.LastEvaluatedKey;
      exclusiveStartKey = lastEvaluatedKey;
    } while (collected.length < limit && exclusiveStartKey);

    const pageItems = collected.slice(0, limit);
    const effectiveLastKey =
      lastEvaluatedKey || collected.length > limit
        ? postItemKeys(
            pageItems[pageItems.length - 1].id,
            pageItems[pageItems.length - 1].createdAt
          )
        : undefined;

    return buildConnection(
      pageItems,
      (post) => postItemKeys(post.id, post.createdAt),
      effectiveLastKey
    );
  }

  async createPost(input: CreatePostInput): Promise<Post> {
    const id = input.id || randomUUID();
    const now = input.createdAt || new Date().toISOString();
    const post: Post = {
      id,
      title: input.title,
      content: input.content,
      authorId: input.authorId,
      tags: input.tags ?? [],
      published: input.published ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.track('PutItem:Post');
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...postItemKeys(post.id, post.createdAt),
          entityType: 'POST',
          ...post,
        },
      })
    );

    return post;
  }

  async updatePost(id: string, input: UpdatePostInput): Promise<Post | null> {
    const setClauses: string[] = ['#updatedAt = :updatedAt'];
    const names: Record<string, string> = { '#updatedAt': 'updatedAt' };
    const values: Record<string, unknown> = { ':updatedAt': new Date().toISOString() };

    if (input.title !== undefined) {
      setClauses.push('#title = :title');
      names['#title'] = 'title';
      values[':title'] = input.title;
    }
    if (input.content !== undefined) {
      setClauses.push('#content = :content');
      names['#content'] = 'content';
      values[':content'] = input.content;
    }
    if (input.tags !== undefined) {
      setClauses.push('#tags = :tags');
      names['#tags'] = 'tags';
      values[':tags'] = input.tags;
    }
    if (input.published !== undefined) {
      setClauses.push('#published = :published');
      names['#published'] = 'published';
      values[':published'] = input.published;
    }

    try {
      this.track('UpdateItem:Post');
      const res = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: postPrimaryKey(id),
          UpdateExpression: `SET ${setClauses.join(', ')}`,
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        })
      );

      return res.Attributes ? toPost(res.Attributes) : null;
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') {
        return null;
      }
      throw err;
    }
  }

  async deletePost(id: string): Promise<boolean> {
    try {
      this.track('DeleteItem:Post');
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: postPrimaryKey(id),
          ConditionExpression: 'attribute_exists(PK)',
        })
      );
      return true;
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') {
        return false;
      }
      throw err;
    }
  }

  // ---- Comments ----

  async listCommentsByPost(
    postId: string,
    options: PaginationOptions = {}
  ): Promise<Connection<Comment>> {
    const limit = normalizeLimit(options.limit);
    const exclusiveStartKey = options.cursor ? decodeCursor(options.cursor) : undefined;

    this.track('Query:ListCommentsByPost');
    const res = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :skPrefix)',
        ExpressionAttributeValues: {
          ':pk': `POST#${postId}`,
          ':skPrefix': 'COMMENT#',
        },
        ScanIndexForward: true,
        Limit: limit,
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      })
    );

    const comments = (res.Items ?? []).map(toComment);
    return buildConnection(
      comments,
      (comment) => commentPrimaryKey(comment.postId, comment.createdAt, comment.id),
      res.LastEvaluatedKey
    );
  }

  async addComment(input: AddCommentInput): Promise<Comment> {
    const id = input.id || randomUUID();
    const createdAt = input.createdAt || new Date().toISOString();
    const comment: Comment = {
      id,
      postId: input.postId,
      authorId: input.authorId,
      content: input.content,
      createdAt,
    };

    this.track('PutItem:Comment');
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...commentItemKeys(comment.postId, comment.authorId, comment.createdAt, comment.id),
          entityType: 'COMMENT',
          ...comment,
        },
      })
    );

    return comment;
  }
}

// ---------------------------------------------------------------------------
// Default singleton & convenience functional exports
// ---------------------------------------------------------------------------

export function createRepository(options: BlogRepositoryOptions = {}): BlogRepository {
  return new BlogRepository(options);
}

export const blogRepo = new BlogRepository();

export const getUserById = (id: string) => blogRepo.getUserById(id);
export const getUserByEmail = (email: string) => blogRepo.getUserByEmail(email);
export const batchGetUsers = (ids: string[]) => blogRepo.batchGetUsers(ids);
export const createUser = (input: CreateUserInput) => blogRepo.createUser(input);
export const getPostById = (id: string) => blogRepo.getPostById(id);
export const listPosts = (options?: PaginationOptions) => blogRepo.listPosts(options);
export const listPostsByAuthor = (authorId: string, options?: PaginationOptions) =>
  blogRepo.listPostsByAuthor(authorId, options);
export const createPost = (input: CreatePostInput) => blogRepo.createPost(input);
export const updatePost = (id: string, input: UpdatePostInput) => blogRepo.updatePost(id, input);
export const deletePost = (id: string) => blogRepo.deletePost(id);
export const listCommentsByPost = (postId: string, options?: PaginationOptions) =>
  blogRepo.listCommentsByPost(postId, options);
export const addComment = (input: AddCommentInput) => blogRepo.addComment(input);
