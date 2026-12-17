import type { BlogRepository, User } from '../../src/db/repo';
import { createLoaders } from '../../src/graphql/loaders';

function makeUser(id: string): User {
  return {
    id,
    email: `${id}@example.com`,
    name: `User ${id}`,
    role: 'USER',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('createLoaders', () => {
  const originalEnv = process.env.DATALOADER_ENABLED;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.DATALOADER_ENABLED;
    } else {
      process.env.DATALOADER_ENABLED = originalEnv;
    }
  });

  it('batches multiple userLoader.load(id) calls into a single batchGetUsers call', async () => {
    delete process.env.DATALOADER_ENABLED;

    const u1 = makeUser('u1');
    const u2 = makeUser('u2');
    const batchGetUsers = jest.fn(async (ids: string[]) => {
      const map = new Map<string, User>();
      for (const id of ids) {
        if (id === 'u1') map.set('u1', u1);
        if (id === 'u2') map.set('u2', u2);
      }
      return map;
    });
    const getUserById = jest.fn();

    const repo = { batchGetUsers, getUserById } as unknown as BlogRepository;
    const loaders = createLoaders(repo);

    const results = await Promise.all([
      loaders.user.load('u1'),
      loaders.user.load('u2'),
      loaders.user.load('u1'),
      loaders.user.load('missing'),
    ]);

    expect(batchGetUsers).toHaveBeenCalledTimes(1);
    expect(batchGetUsers).toHaveBeenCalledWith(['u1', 'u2', 'missing']);
    expect(getUserById).not.toHaveBeenCalled();
    expect(results).toEqual([u1, u2, u1, null]);
  });

  it('bypasses batching and calls getUserById per item when DATALOADER_ENABLED=false', async () => {
    process.env.DATALOADER_ENABLED = 'false';

    const u1 = makeUser('u1');
    const u2 = makeUser('u2');
    const batchGetUsers = jest.fn();
    const getUserById = jest.fn(async (id: string) => {
      if (id === 'u1') return u1;
      if (id === 'u2') return u2;
      return null;
    });

    const repo = { batchGetUsers, getUserById } as unknown as BlogRepository;
    const loaders = createLoaders(repo);

    const results = await Promise.all([
      loaders.user.load('u1'),
      loaders.user.load('u2'),
      loaders.user.load('missing'),
    ]);

    expect(batchGetUsers).not.toHaveBeenCalled();
    expect(getUserById).toHaveBeenCalledTimes(3);
    expect(results).toEqual([u1, u2, null]);
  });
});
