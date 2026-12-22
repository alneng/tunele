import type { NextFunction, Request, Response } from "express";
import Logger from "@/lib/logger";
import { validateSavedGameData } from "@/utils/validation.utils";

const USER_ID = "123456789012345678901";
const PLAYLIST_ID = "37i9dQZF1DXcBWIGoYBM5M";

const skipped = {
  answer: { formattedString: "", song: "", artists: [] },
  isCorrect: false,
  isSkipped: true,
  isArtist: false,
};
const correct = {
  answer: { formattedString: "Song - A, B", song: "Song", artists: ["A", "B"] },
  isCorrect: true,
  isSkipped: false,
  isArtist: true,
};
const longAnswer = {
  formattedString: "x".repeat(2000),
  song: "x".repeat(500),
  artists: Array(50).fill("x".repeat(500)),
};

function validBody() {
  return {
    main: [
      // A lost game: six guesses, none correct, score 0.
      { id: 1, score: 0, hasStarted: true, hasFinished: true, guessList: Array(6).fill(skipped) },
      { id: 2, score: 2, hasStarted: true, hasFinished: true, guessList: [skipped, correct] },
      { id: 3, score: 0, hasStarted: true, hasFinished: false, guessList: [skipped] },
    ],
    custom: {
      [PLAYLIST_ID]: [
        { id: 1, score: 1, hasStarted: true, hasFinished: true, guessList: [correct] },
      ],
    },
  };
}

type Body = ReturnType<typeof validBody>;
type Result = Body["main"][number];

function run(body: unknown) {
  const req = { body, params: { id: USER_ID } } as unknown as Request;
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as Response;
  const next = jest.fn() as NextFunction;
  validateSavedGameData(req, res, next);
  return { req, res, json, next };
}

const withMain = (b: Body, index: number, result: unknown) => ({
  ...b,
  main: b.main.map((r, i) => (i === index ? result : r)),
});
const withGuess = (b: Body, guess: unknown) =>
  withMain(b, 1, { ...b.main[1], guessList: [skipped, guess] });

describe("validateSavedGameData", () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger, "warn").mockImplementation(() => Logger);
  });
  afterEach(() => warn.mockRestore());

  it.each<{ case: string; edit: (body: Body) => unknown }>([
    { case: "a complete body", edit: (b) => b },
    { case: "no results at all", edit: () => ({ main: [], custom: {} }) },
    { case: "a playlist with no results", edit: (b) => ({ ...b, custom: { [PLAYLIST_ID]: [] } }) },
    {
      case: "an unstarted result",
      edit: (b) => withMain(b, 2, { ...b.main[2], hasStarted: false, guessList: [] }),
    },
    {
      case: "a guess with strings at their limits",
      edit: (b) => withGuess(b, { ...correct, answer: longAnswer }),
    },
  ])("passes $case through", ({ edit }) => {
    const body = edit(validBody());
    const { req, res, next } = run(body);

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toEqual(body);
    expect(warn).not.toHaveBeenCalled();
  });

  it("strips keys the schema does not know at every level", () => {
    const body = validBody();
    const tampered = {
      ...body,
      userSub: "someone-else",
      main: [
        {
          ...body.main[1],
          gameId: 999,
          guessList: [{ ...correct, extra: 1, answer: { ...correct.answer, extra: 1 } }],
        },
      ],
    };

    const { req, next } = run(tampered);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toStrictEqual({
      main: [{ ...body.main[1], guessList: [correct] }],
      custom: body.custom,
    });
  });

  it.each<{ case: string; index: number; result: (r: Result) => unknown }>([
    { case: "a non-integer score", index: 0, result: (r) => ({ ...r, score: 1.5 }) },
    { case: "a score of 7", index: 0, result: (r) => ({ ...r, score: 7 }) },
    { case: "a negative score", index: 0, result: (r) => ({ ...r, score: -1 }) },
    { case: "a game ID of 0", index: 0, result: (r) => ({ ...r, id: 0 }) },
    { case: "a game ID past the integer column", index: 0, result: (r) => ({ ...r, id: 2 ** 31 }) },
    { case: "a string game ID", index: 0, result: (r) => ({ ...r, id: "1" }) },
    { case: "a string boolean", index: 0, result: (r) => ({ ...r, hasFinished: "true" }) },
    { case: "a missing guess list", index: 0, result: (r) => ({ ...r, guessList: undefined }) },
    {
      case: "seven guesses",
      index: 0,
      result: (r) => ({ ...r, guessList: Array(7).fill(skipped) }),
    },
    {
      case: "a guess list over the size limit",
      index: 0,
      result: (r) => ({ ...r, guessList: Array(6).fill({ ...skipped, answer: longAnswer }) }),
    },
    {
      case: "a string guess flag",
      index: 1,
      result: (r) => ({ ...r, guessList: [skipped, { ...correct, isCorrect: "false" }] }),
    },
    {
      case: "an oversized song",
      index: 1,
      result: (r) => ({
        ...r,
        guessList: [skipped, { ...correct, answer: { ...correct.answer, song: "x".repeat(501) } }],
      }),
    },
    {
      case: "an oversized formatted string",
      index: 1,
      result: (r) => ({
        ...r,
        guessList: [
          skipped,
          { ...correct, answer: { ...correct.answer, formattedString: "x".repeat(2001) } },
        ],
      }),
    },
    {
      case: "too many artists",
      index: 1,
      result: (r) => ({
        ...r,
        guessList: [
          skipped,
          { ...correct, answer: { ...correct.answer, artists: Array(51).fill("A") } },
        ],
      }),
    },
    {
      case: "a NUL character in a song",
      index: 1,
      result: (r) => ({
        ...r,
        guessList: [skipped, { ...correct, answer: { ...correct.answer, song: "a\u0000b" } }],
      }),
    },
    { case: "a non-object result", index: 2, result: () => "result" },
  ])("drops a result with $case and keeps the rest", ({ index, result }) => {
    const body = validBody();
    const { req, res, next } = run(withMain(body, index, result(body.main[index])));

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toStrictEqual({
      main: body.main.filter((_, i) => i !== index),
      custom: body.custom,
    });
    expect(warn).toHaveBeenCalledWith(expect.any(String), { userId: USER_ID, invalid: 1 });
  });

  it.each<{
    case: string;
    custom: Record<string, unknown>;
    kept: Record<string, unknown>;
    invalid: number;
  }>([
    {
      case: "a key of the wrong length",
      custom: { [PLAYLIST_ID.slice(1)]: [{}, {}] },
      kept: {},
      invalid: 2,
    },
    {
      case: "a non-alphanumeric key",
      custom: { [`${PLAYLIST_ID.slice(1)}-`]: [{}] },
      kept: {},
      invalid: 1,
    },
    {
      case: "a value that is not an array",
      custom: { ["a".repeat(22)]: {} },
      kept: { ["a".repeat(22)]: [] },
      invalid: 1,
    },
  ])("drops a playlist with $case and keeps the rest", ({ custom, kept, invalid }) => {
    const body = validBody();
    const { req, next } = run({ ...body, custom: { ...body.custom, ...custom } });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toStrictEqual({ main: body.main, custom: { ...body.custom, ...kept } });
    expect(warn).toHaveBeenCalledWith(expect.any(String), { userId: USER_ID, invalid });
  });

  it.each<{ case: string; path?: string; body: unknown }>([
    { case: "a non-object body", body: [] },
    { case: "a missing main", path: "main", body: { custom: {} } },
    { case: "a missing custom", path: "custom", body: { main: [] } },
    { case: "a main that is not an array", path: "main", body: { main: {}, custom: {} } },
    { case: "a custom that is not an object", path: "custom", body: { main: [], custom: [] } },
  ])("responds 400 for $case without echoing values", ({ path, body }) => {
    const { res, json, next } = run(body);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    const { errors } = json.mock.calls[0][0];
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      expect(Object.keys(error).sort()).toEqual(
        "path" in error ? ["location", "msg", "path", "type"] : ["location", "msg", "type"],
      );
      expect(error).toMatchObject({ type: "field", location: "body", msg: expect.any(String) });
    }
    if (path) expect(errors.map((e: { path?: string }) => e.path)).toContain(path);
  });
});
