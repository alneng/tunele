import type { Request } from "express";
import { validationResult } from "express-validator";
import { isValidScore } from "@/utils/validation.utils";

async function validate(score: unknown) {
  const req = { body: { score } } as Request;
  await isValidScore().run(req);
  return { valid: validationResult(req).isEmpty(), score: req.body.score };
}

describe("isValidScore", () => {
  it.each([
    { input: 0, score: 0 },
    { input: 6, score: 6 },
    { input: "3", score: 3 },
  ])("accepts $input as $score", async ({ input, score }) => {
    await expect(validate(input)).resolves.toStrictEqual({ valid: true, score });
  });

  it.each([7, -1, 2.5, "x", [3], [], [3, 4], undefined])("rejects %p", async (input) => {
    await expect(validate(input)).resolves.toMatchObject({ valid: false });
  });
});
