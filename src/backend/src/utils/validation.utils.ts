import { Request, Response, NextFunction } from "express";
import { ValidationChain, validationResult } from "express-validator";
import { DateTime } from "luxon";
import { z } from "zod";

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

export function isValidTimezoneString(tz: string) {
  return function (req: Request, res: Response, next: NextFunction) {
    const timeZoneQuery = req.query[tz];
    const { timeZone } = req.body;
    const timeZoneValue = timeZoneQuery ?? timeZone ?? "invalid";
    if (!DateTime.local().setZone(timeZoneValue).isValid) {
      return res.status(400).json({
        errors: [{ type: "field", msg: "Invalid timeZone", location: "query" }],
      });
    }
    next();
  };
}

export function isValidUserId(validationObject: ValidationChain) {
  return validationObject.isString().notEmpty().isLength({ min: 21, max: 21 });
}

// Spotify sets no documented length limits; these sit far above real titles and artist lists
// while keeping one stored guess small.
const formattedTrackSchema = z.object({
  formattedString: z.string().max(2000),
  song: z.string().max(500),
  artists: z.array(z.string().max(500)).max(50),
});

const trackGuessSchema = z.object({
  answer: formattedTrackSchema,
  isCorrect: z.boolean(),
  isSkipped: z.boolean(),
  isArtist: z.boolean(),
});

const MAX_GUESSES = 6;

const gameResultSchema = z.object({
  // game_number is a Postgres integer; a larger ID would make the lookup error, not match nothing.
  id: z.int().positive().max(2_147_483_647),
  score: z.int().min(0).max(MAX_GUESSES),
  hasStarted: z.boolean(),
  hasFinished: z.boolean(),
  guessList: z.array(trackGuessSchema).max(MAX_GUESSES),
});

export const savedGameDataSchema = z.object({
  main: z.array(gameResultSchema),
  custom: z.record(z.string().regex(/^[A-Za-z0-9]{22}$/), z.array(gameResultSchema)),
});

function formatPath(path: PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : `${i > 0 ? "." : ""}${String(key)}`))
    .join("");
}

/**
 * Replaces `req.body` with its parsed value, dropping unknown keys. On failure responds 400 in the
 * shape `validateInputs` uses, naming fields but never echoing submitted values.
 */
export function validateBody(schema: z.ZodType) {
  return function (req: Request, res: Response, next: NextFunction) {
    const result = schema.safeParse(req.body);
    if (result.success) {
      req.body = result.data;
      return next();
    }
    const errors = result.error.issues.map((issue) => {
      // A rejected record key is itself submitted data, so point at the record instead.
      const path = issue.code === "invalid_key" ? issue.path.slice(0, -1) : issue.path;
      return {
        type: "field",
        msg: issue.message,
        location: "body",
        ...(path.length > 0 && { path: formatPath(path) }),
      };
    });
    return res.status(400).json({ errors });
  };
}
