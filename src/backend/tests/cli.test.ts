import { runCommand } from "../scripts/lib/cli";
import { failedSessionsInsert } from "@test/fixtures/query-error.fixtures";

describe("runCommand", () => {
  it.each([
    {
      case: "a failed query",
      error: failedSessionsInsert(),
      shown: "Failed: DrizzleQueryError (code 23505, table sessions, constraint sessions_pkey)",
    },
    {
      case: "an error a script raises on purpose",
      error: new Error("The main playlist is missing"),
      shown: "Failed: The main playlist is missing",
    },
    {
      case: "an error wrapping another",
      error: new Error("wrapper quoting player@example.com", { cause: new Error("inner") }),
      shown: "Failed: Error",
    },
    {
      case: "a library error",
      error: new SyntaxError('"player@example.com" is not valid JSON'),
      shown: "Failed: SyntaxError",
    },
    {
      case: "a network error",
      error: new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 203.0.113.9:443"), {
          code: "ECONNREFUSED",
        }),
      }),
      shown: "Failed: TypeError (code ECONNREFUSED)",
    },
    {
      case: "a thrown non-error",
      error: "player@example.com",
      shown: "Failed: unknown error",
    },
  ])("exits 1 on $case, printing only the safe description", async (c) => {
    const printed: string[] = [];

    const code = await runCommand(
      "usage",
      () => Promise.reject(c.error),
      (text) => printed.push(text),
    );

    expect(code).toBe(1);
    expect(printed).toStrictEqual([c.shown]);
  });
});
