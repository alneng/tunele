import { buildRepos, type DbExecutor } from "@/db/registry";
import { mockRepos } from "@test/helpers/mockRepos";

function methodNames(instance: object) {
  return Object.getOwnPropertyNames(Object.getPrototypeOf(instance))
    .filter((name) => name !== "constructor")
    .sort();
}

describe("mockRepos", () => {
  it("mocks every method of every registered repo and runs transactions on the same mocks", async () => {
    const real = buildRepos({} as DbExecutor);
    const { repos, withTransaction } = mockRepos();

    expect(Object.keys(repos).sort()).toEqual(Object.keys(real).sort());
    for (const [name, repo] of Object.entries(real)) {
      const mocked = repos[name as keyof typeof repos] as unknown as Record<string, unknown>;
      expect({ repo: name, methods: Object.keys(mocked).sort() }).toEqual({
        repo: name,
        methods: methodNames(repo),
      });
      for (const method of methodNames(repo))
        expect(jest.isMockFunction(mocked[method])).toBe(true);
    }

    const seen = await withTransaction(async (txRepos) => txRepos);
    expect(seen).toBe(repos);
  });
});
