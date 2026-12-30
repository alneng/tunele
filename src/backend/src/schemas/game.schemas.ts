import { z } from "zod";
import { isValidTimeZone } from "@/utils/date.utils";

export const MAX_GUESSES = 6;

/** The guess that won, or 0 for a loss. */
export const scoreSchema = z.int().min(0).max(MAX_GUESSES);

// The ID goes into Spotify API URLs, so it must not hold characters that could change the path.
export const spotifyPlaylistIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9]{22}$/, "Must be 22 letters or digits");

const timeZoneSchema = z.string().refine(isValidTimeZone, "Must be a valid time zone");

export const playlistParamsSchema = z.object({ playlistId: spotifyPlaylistIdSchema });

export const dailySongQuerySchema = z.object({ timeZone: timeZoneSchema });

export const customDailySongQuerySchema = dailySongQuerySchema.extend({
  // Any value but "1" means no refresh; without optional(), zod rejects a request that omits it.
  r: z
    .unknown()
    .optional()
    .transform((value) => value === "1"),
});

export const statsBodySchema = z.object({ score: scoreSchema, timeZone: timeZoneSchema });
