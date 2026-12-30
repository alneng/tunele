import { z } from "zod";
import { MAX_GUESSES, scoreSchema, spotifyPlaylistIdSchema } from "@/schemas/game.schemas";
import type { GameResult, SavedGameData } from "@/types/game.types";

export const userParamsSchema = z.object({ id: z.string().length(21) });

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

// Bounds what one stored play costs; real guess lists serialize to well under 2 KB.
const MAX_GUESS_LIST_CHARS = 32_768;

const gameResultSchema = z.object({
  // game_number is a Postgres integer; a larger ID would make the lookup error, not match nothing.
  id: z.int().positive().max(2_147_483_647),
  score: scoreSchema,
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

/**
 * Parses to the results that match the schema, without unknown keys, and how many did not match.
 *
 * Only the outer shape is required. The client re-sends every stored result on each sync, so
 * rejecting the body over one bad result would block that user's syncs for good; results are
 * checked one by one instead.
 */
export const savedGameDataBodySchema = z
  .object({
    main: z.array(z.unknown()),
    custom: z.record(z.string(), z.unknown()),
  })
  .transform((body): { data: SavedGameData; invalid: number } => {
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
    for (const [key, items] of Object.entries(body.custom)) {
      if (spotifyPlaylistIdSchema.safeParse(key).success) custom[key] = validResults(items);
      else invalid += Array.isArray(items) ? items.length : 1;
    }
    return { data: { main: validResults(body.main), custom }, invalid };
  });
