const shared = {
  preset: "ts-jest",
  testEnvironment: "node",
  // testMatch globs stay relative: on Windows <rootDir> expands with backslashes, which glob
  // matching reads as escapes, so paths under a dot-directory (such as a worktree) never match.
  roots: ["<rootDir>/tests"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
    "^@test/(.*)$": "<rootDir>/tests/$1",
  },
};

export default {
  projects: [
    {
      ...shared,
      displayName: "unit",
      testMatch: ["**/*.test.ts"],
      testPathIgnorePatterns: ["/node_modules/", "\\.int\\.test\\.ts$"],
    },
    {
      ...shared,
      displayName: "integration",
      testMatch: ["**/*.int.test.ts"],
      // Project-level globalSetup runs only when this project has tests to run, so unit-only
      // runs never start a container.
      globalSetup: "<rootDir>/tests/integration/globalSetup.ts",
      globalTeardown: "<rootDir>/tests/integration/globalTeardown.ts",
      setupFilesAfterEnv: ["<rootDir>/tests/integration/setup.ts"],
    },
  ],
};
