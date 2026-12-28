import { Request, Response, NextFunction } from "express";
import { body, ValidationChain, validationResult } from "express-validator";
import { z } from "zod";
import Logger from "@/lib/logger";
import type { GameResult, SavedGameData } from "@/types/game.types";
import { isValidTimeZone } from "@/utils/date.utils";

export const validateInputs = (req: Request, res: Response, next: NextFunction) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

export function isValidJsonBody() {
  return function (req: Request, res: Response, next: NextFunction) {
    if (req.is("json")) {
      return next();
    }
    return res.status(400).json({
      errors: [{ type: "field", msg: "Invalid body", location: "body" }],
    });
  };
}

export function isValidPlaylistId(validationObject: ValidationChain) {
  return validationObject.isString().notEmpty().isLength({ min: 22, max: 22 });
}

/**
 * Requires a valid `timeZone` in the part of the request the controller reads it from. Luxon treats
 * an undefined zone as the server's, so one sent elsewhere would silently yield the server's date.
 */
export function isValidTimezone(location: "query" | "body") {
  return function (req: Request, res: Response, next: NextFunction) {
    const { timeZone } = req[location];
    if (typeof timeZone !== "string" || !isValidTimeZone(timeZone)) {
      return res.status(400).json({
        errors: [{ type: "field", msg: "Invalid timeZone", location }],
      });
    }
    next();
  };
}

/** A stats score, converted to a number. Arrays are rejected: isInt would check each element. */
export function isValidScore() {
  return body("score").not().isArray().isInt({ min: 0, max: 6 }).toInt();
}

export function isValidUserId(validationObject: ValidationChain) {
  return validationObject.isString().notEmpty().isLength({ min: 21, max: 21 });
}

// jsonb rejects the NUL character, so a stored string holding one would fail the write with a 500.
const storedText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => !text.includes("\u0000"), "Must not contain NUL characters");

// Guesses are built from served tracks, whose titles and artist lists are stored as Spotify sends
// them, so these sit far above real data: rejecting one guess blocks every later sync.
const formattedTrackSchema = z.object({
  formattedString: storedText(2000),
  song: storedText(500),
  artists: z.array(storedText(500)).max(50),
});

const trackGuessSchema = z.object({
  answer: formattedTrackSchema,
  isCorrect: z.boolean(),
  isSkipped: z.boolean(),
  isArtist: z.boolean(),
});

const MAX_GUESSES = 6;
// Bounds what one stored play costs; real guess lists serialize to well under 2 KB.
const MAX_GUESS_LIST_CHARS = 32_768;

const gameResultSchema = z.object({
  // game_number is a Postgres integer; a larger ID would make the lookup error, not match nothing.
  id: z.int().positive().max(2_147_483_647),
  score: z.int().min(0).max(MAX_GUESSES),
  hasStarted: z.boolean(),
  hasFinished: z.boolean(),
  guessList: z
    .array(trackGuessSchema)
    .max(MAX_GUESSES)
    .refine(
      (guesses) => JSON.stringify(guesses).length <= MAX_GUESS_LIST_CHARS,
      `Must serialize to at most ${MAX_GUESS_LIST_CHARS} characters`,
    ),
}) satisfies z.ZodType<GameResult>;

const PLAYLIST_KEY = /^[A-Za-z0-9]{22}$/;

// Only the outer shape is required. The client re-sends every stored result on each sync, so
// rejecting the body over one bad result would block that user's syncs for good; results are
// checked one by one instead.
const savedGameDataEnvelope = z.object({
  main: z.array(z.unknown()),
  custom: z.record(z.string(), z.unknown()),
});

function formatPath(path: PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : `${i > 0 ? "." : ""}${String(key)}`))
    .join("");
}

/**
 * Replaces `req.body` with the results that match the schema, without unknown keys, and logs how
 * many it dropped. Responds 400, in the shape `validateInputs` uses, only when `main` or `custom`
 * is missing or malformed; errors name fields but never echo submitted values.
 */
export function validateSavedGameData(req: Request, res: Response, next: NextFunction) {
  const envelope = savedGameDataEnvelope.safeParse(req.body);
  if (!envelope.success) {
    const errors = envelope.error.issues.map((issue) => ({
      type: "field",
      msg: issue.message,
      location: "body",
      ...(issue.path.length > 0 && { path: formatPath(issue.path) }),
    }));
    return res.status(400).json({ errors });
  }

  let invalid = 0;
  const validResults = (items: unknown): GameResult[] => {
    if (!Array.isArray(items)) {
      invalid += 1;
      return [];
    }
    return items.flatMap((item) => {
      const result = gameResultSchema.safeParse(item);
      if (result.success) return [result.data];
      invalid += 1;
      return [];
    });
  };

  const custom: SavedGameData["custom"] = {};
  for (const [key, items] of Object.entries(envelope.data.custom)) {
    if (PLAYLIST_KEY.test(key)) custom[key] = validResults(items);
    else invalid += Array.isArray(items) ? items.length : 1;
  }
  req.body = { main: validResults(envelope.data.main), custom } satisfies SavedGameData;

  if (invalid > 0) {
    Logger.warn("Dropped invalid synced results", { userId: req.params.id, invalid });
  }
  next();
}
