import jwt from 'jsonwebtoken';
import { buildSchema, parse, validate } from 'graphql';
import depthLimit from 'graphql-depth-limit';
import { verifyBearerToken, requireUserId } from '../../src/lib/auth';
import { typeDefs } from '../../src/graphql/schema';
import { resolvers } from '../../src/graphql/resolvers';

describe('JWT Auth & Depth Limit', () => {
  const secret = 'test-secret-key';

  beforeAll(() => {
    process.env.JWT_SECRET = secret;
  });

  afterAll(() => {
    delete process.env.JWT_SECRET;
  });

  it('returns null when Authorization header is absent', async () => {
    await expect(verifyBearerToken(undefined)).resolves.toBeNull();
  });

  it('extracts sub from a valid Bearer token', async () => {
    const token = jwt.sign({ sub: 'user-123' }, secret, { expiresIn: '1h' });
    await expect(verifyBearerToken(`Bearer ${token}`)).resolves.toBe('user-123');
  });

  it('rejects invalid or expired tokens', async () => {
    await expect(verifyBearerToken('Basic abc')).rejects.toThrow('Invalid Authorization header format');
    await expect(verifyBearerToken('Bearer invalid.token.here')).rejects.toThrow('Invalid or expired token');
  });

  it('requireUserId throws when unauthenticated', () => {
    expect(() => requireUserId(null)).toThrow('Authentication required');
    expect(requireUserId('user-123')).toBe('user-123');
  });

  it('blocks queries exceeding depth limit of 5', () => {
    const schema = buildSchema(typeDefs);
    const shallow = parse(`query { posts(limit: 2) { edges { node { id title author { name } } } } }`);
    const deep = parse(`query { posts(limit: 1) { edges { node { author { posts(limit: 1) { edges { node { id } } } } } } } }`);

    expect(validate(schema, shallow, [depthLimit(5)])).toHaveLength(0);
    expect(validate(schema, deep, [depthLimit(5)]).length).toBeGreaterThan(0);
  });

  it('forbids updating another user post', async () => {
    const fakeRepo = {
      getPostById: jest.fn().mockResolvedValue({ id: 'p1', authorId: 'owner-1' }),
      updatePost: jest.fn(),
    } as any;

    await expect(
      resolvers.Mutation.updatePost(
        null,
        { id: 'p1', input: { title: 'hacked' } },
        { repo: fakeRepo, loaders: {} as any, userId: 'other-user' }
      )
    ).rejects.toThrow('Forbidden');
  });
});
