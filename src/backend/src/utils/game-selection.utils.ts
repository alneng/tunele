import { DrizzleQueryError } from "drizzle-orm";
import pg from "pg";
import { getPreview, SpotifyApiError } from "spotify-audio-previews";
import { repos } from "@/db";
import type { GameWithTrack } from "@/db/repos/games.repo";
import type { CandidateTrack } from "@/db/repos/playlists.repo";
import Logger from "@/lib/logger";
import { EmptyPlaylistException, HttpException } from "@/utils/errors.utils";

/** Failed scrapes one call tolerates before treating the playlist as having no usable songs. */
export const MAX_SCRAPE_ATTEMPTS = 5;

const FAILURE_MESSAGE = "Failed to choose new game track";

// Database error messages can embed query parameters, so those report only their name and code.
function describeError(error: unknown) {
  if (error instanceof DrizzleQueryError) {
    const cause = error.cause instanceof pg.DatabaseError ? error.cause : undefined;
    return { errorName: "DrizzleQueryError", errorCode: cause?.code };
  }
  if (error instanceof pg.DatabaseError) {
    return { errorName: error.name, errorCode: error.code };
  }
  if (error instanceof SpotifyApiError) {
    return { errorName: error.name, errorMessage: error.message, errorStatus: error.statusCode };
  }
  if (error instanceof Error) {
    return { errorName: error.name, errorMessage: error.message };
  }
  return { errorName: typeof error };
}

/** The scraped preview, or null when Spotify has none for the track. */
async function scrapePreview(track: CandidateTrack): Promise<string | null> {
  try {
    return await getPreview(track.spotifyId);
  } catch (error) {
    if (error instanceof SpotifyApiError && error.statusCode === 404) return null;
    throw error;
  }
}

async function pickAndCreate(playlistId: number, date: string): Promise<GameWithTrack> {
  if ((await repos.playlists.countTracks(playlistId)) === 0) throw new EmptyPlaylistException();

  // One reset per call: a second would mean the reset round found only tracks without previews.
  let resetAllowed = true;
  let failedScrapes = 0;

  for (;;) {
    const pick = await repos.playlists.pickCandidate(playlistId, resetAllowed);
    if (!pick) throw new EmptyPlaylistException();
    if (pick.didReset) resetAllowed = false;
    const { track } = pick;

    let previewUrl = track.previewUrl;
    if (!previewUrl) {
      try {
        previewUrl = await scrapePreview(track);
      } catch (error) {
        // A transient failure says nothing about the track, so it stays eligible.
        Logger.error("Failed to scrape track preview", {
          playlistId,
          trackId: track.id,
          spotifyId: track.spotifyId,
          date,
          ...describeError(error),
        });
        throw new HttpException(500, FAILURE_MESSAGE);
      }

      if (!previewUrl) {
        await repos.tracks.markPreviewUnavailable(track.id);
        failedScrapes += 1;
        if (failedScrapes >= MAX_SCRAPE_ATTEMPTS) {
          Logger.warn("No preview found within the scrape limit", {
            playlistId,
            date,
            failedScrapes,
          });
          throw new EmptyPlaylistException();
        }
        continue;
      }
      await repos.tracks.setPreviewUrl(track.id, previewUrl);
    }

    const { game } = await repos.games.insertOrGet(playlistId, date, track.id, previewUrl);
    return game;
  }
}

/**
 * Picks an unplayed track for the playlist's game on `date` ("yyyy-MM-dd") and creates the game,
 * resetting the playlist at most once when every track has been played. Returns the game a
 * concurrent request created first if there is one.
 *
 * Don't call this while holding a transaction: its repo calls take the playlist lock on their own
 * connections, and it scrapes over the network between them.
 */
export async function chooseNewGameTrack(playlistId: number, date: string): Promise<GameWithTrack> {
  try {
    return await pickAndCreate(playlistId, date);
  } catch (error) {
    if (error instanceof HttpException) throw error;
    Logger.error(FAILURE_MESSAGE, { playlistId, date, ...describeError(error) });
    throw new HttpException(500, FAILURE_MESSAGE);
  }
}
