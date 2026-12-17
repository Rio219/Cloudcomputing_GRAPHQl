import DataLoader from 'dataloader';
import type { BlogRepository, User } from '../db/repo';

export interface GraphQLLoaders {
  user: DataLoader<string, User | null>;
}

/**
 * Creates per-request DataLoaders.
 * When DATALOADER_ENABLED === 'false', bypasses batching and calls repo.getUserById
 * per item so N+1 vs DataLoader can be benchmarked.
 */
export function createLoaders(repo: BlogRepository): GraphQLLoaders {
  const enabled = process.env.DATALOADER_ENABLED !== 'false';

  const user = enabled
    ? new DataLoader<string, User | null>(async (ids) => {
        const map = await repo.batchGetUsers([...ids]);
        return ids.map((id) => map.get(id) ?? null);
      })
    : new DataLoader<string, User | null>(
        async (ids) => Promise.all(ids.map((id) => repo.getUserById(id))),
        { batch: false, cache: false }
      );

  return { user };
}
