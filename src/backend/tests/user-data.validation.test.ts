import type { NextFunction, Request, Response } from "express";
import { savedGameDataSchema, validateBody } from "@/utils/validation.utils";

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

function run(body: unknown) {
  const req = { body } as Request;
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as Response;
  const next = jest.fn() as NextFunction;
  validateBody(savedGameDataSchema)(req, res, next);
  return { req, res, json, next };
}

describe("validateBody(savedGameDataSchema)", () => {
  it.each<{ case: string; edit: (body: Body) => unknown }>([
    { case: "a complete body", edit: (b) => b },
    { case: "no results at all", edit: () => ({ main: [], custom: {} }) },
    { case: "a playlist with no results", edit: (b) => ({ ...b, custom: { [PLAYLIST_ID]: [] } }) },
    {
      case: "an unstarted result",
      edit: (b) => ({ ...b, main: [{ ...b.main[2], hasStarted: false, guessList: [] }] }),
    },
    {
      case: "long but plausible strings",
      edit: (b) => {
        const answer = {
          formattedString: "x".repeat(2000),
          song: "x".repeat(500),
          artists: Array(50).fill("x".repeat(500)),
        };
        b.main[0].guessList = [{ ...correct, answer }];
        return b;
      },
    },
  ])("passes $case through", ({ edit }) => {
    const body = edit(validBody());
    const { req, res, next } = run(body);

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toEqual(body);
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

  it.each<{ case: string; path?: string; edit: (body: Body) => unknown }>([
    { case: "a non-object body", edit: () => [] },
    { case: "a missing main", path: "main", edit: (b) => ({ custom: b.custom }) },
    { case: "a missing custom", path: "custom", edit: (b) => ({ main: b.main }) },
    {
      case: "a non-integer score",
      path: "main[0].score",
      edit: (b) => ((b.main[0].score = 1.5), b),
    },
    { case: "a score of 7", path: "main[0].score", edit: (b) => ((b.main[0].score = 7), b) },
    { case: "a negative score", path: "main[0].score", edit: (b) => ((b.main[0].score = -1), b) },
    { case: "a game ID of 0", path: "main[0].id", edit: (b) => ((b.main[0].id = 0), b) },
    {
      case: "a game ID past the integer column",
      path: "main[0].id",
      edit: (b) => ((b.main[0].id = 2 ** 31), b),
    },
    {
      case: "a string game ID",
      path: "main[0].id",
      edit: (b) => ({ ...b, main: [{ ...b.main[0], id: "1" }] }),
    },
    {
      case: "a string boolean",
      path: "main[0].hasFinished",
      edit: (b) => ({ ...b, main: [{ ...b.main[0], hasFinished: "true" }] }),
    },
    {
      case: "a string guess flag",
      path: "main[1].guessList[1].isCorrect",
      edit: (b) => ((b.main[1].guessList[1] = { ...correct, isCorrect: "false" as never }), b),
    },
    {
      case: "seven guesses",
      path: "main[0].guessList",
      edit: (b) => ((b.main[0].guessList = Array(7).fill(skipped)), b),
    },
    {
      case: "a missing guess list",
      path: "main[0].guessList",
      edit: (b) => ({ ...b, main: [{ ...b.main[0], guessList: undefined }] }),
    },
    {
      case: "an oversized song",
      path: "main[1].guessList[1].answer.song",
      edit: (b) => (
        (b.main[1].guessList[1] = {
          ...correct,
          answer: { ...correct.answer, song: "x".repeat(501) },
        }),
        b
      ),
    },
    {
      case: "an oversized formatted string",
      path: "main[1].guessList[1].answer.formattedString",
      edit: (b) => (
        (b.main[1].guessList[1] = {
          ...correct,
          answer: { ...correct.answer, formattedString: "x".repeat(2001) },
        }),
        b
      ),
    },
    {
      case: "too many artists",
      path: "main[1].guessList[1].answer.artists",
      edit: (b) => (
        (b.main[1].guessList[1] = {
          ...correct,
          answer: { ...correct.answer, artists: Array(51).fill("A") },
        }),
        b
      ),
    },
    {
      case: "a NUL character in a song",
      path: "main[1].guessList[1].answer.song",
      edit: (b) => (
        (b.main[1].guessList[1] = { ...correct, answer: { ...correct.answer, song: "a\u0000b" } }),
        b
      ),
    },
    {
      case: "a guess list over the size limit",
      path: "main[0].guessList",
      edit: (b) => {
        const answer = {
          formattedString: "x".repeat(2000),
          song: "x".repeat(500),
          artists: Array(50).fill("x".repeat(500)),
        };
        b.main[0].guessList = Array(6).fill({ ...skipped, answer });
        return b;
      },
    },
    {
      case: "a playlist key of the wrong length",
      path: "custom",
      edit: (b) => ({ ...b, custom: { [PLAYLIST_ID.slice(1)]: [] } }),
    },
    {
      case: "a playlist key with a non-alphanumeric character",
      path: "custom",
      edit: (b) => ({ ...b, custom: { [`${PLAYLIST_ID.slice(1)}-`]: [] } }),
    },
    {
      case: "a playlist that is not an array",
      path: `custom.${PLAYLIST_ID}`,
      edit: (b) => ({ ...b, custom: { [PLAYLIST_ID]: {} } }),
    },
  ])("responds 400 for $case without echoing values", ({ path, edit }) => {
    const body = edit(validBody());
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
