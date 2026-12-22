import { buildRepos, type DbExecutor, type Repos } from "@/db/registry";

export type MockRepos = { [K in keyof Repos]: jest.Mocked<Repos[K]> };

function mockMethods<T extends object>(instance: T): jest.Mocked<T> {
  const proto = Object.getPrototypeOf(instance);
  const mocked: Record<string, jest.Mock> = {};
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name !== "constructor" && typeof proto[name] === "function") mocked[name] = jest.fn();
  }
  return mocked as unknown as jest.Mocked<T>;
}

/**
 * A stand-in for `@/db`: every method of every repo in the real registry becomes a `jest.fn()`,
 * so new repos and methods are covered without touching this file. `withTransaction` runs its
 * callback with the same mocked registry. Use it as the module factory:
 * `jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos())`.
 */
export function mockRepos() {
  // The executor is never used: building the registry only reads each repo's prototype.
  const real = buildRepos({} as DbExecutor);
  const repos = Object.fromEntries(
    Object.entries(real).map(([name, repo]) => [name, mockMethods(repo as object)]),
  ) as MockRepos;
  const withTransaction = jest.fn(<T>(fn: (txRepos: MockRepos) => Promise<T>) => fn(repos));
  return { repos, withTransaction };
}
