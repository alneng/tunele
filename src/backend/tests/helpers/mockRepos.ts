import { buildRepos, type DbExecutor, type Repos } from "@/db/registry";

export type MockRepos = { [K in keyof Repos]: jest.Mocked<Repos[K]> };

// Repos are classes: their methods live on the prototype chain, not on the instance.
function mockMethods<T extends object>(instance: T): jest.Mocked<T> {
  const mocked: Record<string, jest.Mock> = {};
  let proto = Object.getPrototypeOf(instance);
  if (proto === Object.prototype) throw new Error("mockRepos expects each repo to be a class");
  for (; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      // Read the descriptor rather than proto[name], which would run a getter against the prototype.
      const isMethod = typeof Object.getOwnPropertyDescriptor(proto, name)?.value === "function";
      if (name !== "constructor" && isMethod && !Object.hasOwn(mocked, name)) {
        mocked[name] = jest.fn();
      }
    }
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
  // Repo constructors only store the executor, so a stub is enough to build the registry.
  const real = buildRepos({} as DbExecutor);
  const repos = Object.fromEntries(
    Object.entries(real).map(([name, repo]) => [name, mockMethods(repo as object)]),
  ) as MockRepos;
  const withTransaction = jest.fn(<T>(fn: (txRepos: MockRepos) => Promise<T>) => fn(repos));
  return { repos, withTransaction };
}
