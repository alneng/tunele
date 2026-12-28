import { parseArgs } from "node:util";
import { CacheKeys } from "@/utils/redis.utils";
import { OperatorError, runCommand, UsageError } from "../lib/cli";
import { type DirectDatabase, openDirectDatabase } from "../lib/direct-db";
import {
  type FetchPlaylist,
  loadMainPlaylist,
  type LoadSummary,
  resetMainPlaylist,
} from "./main-playlist";

const LOAD_USAGE = [
  "Usage: DATABASE_DIRECT_URL=<url> yarn main-playlist:load <spotifyPlaylistId> --confirm <host>",
  "  Run from src/backend. Spotify and Redis settings come from the app's .env there.",
].join("\n");
const RESET_USAGE = [
  "Usage: DATABASE_DIRECT_URL=<url> yarn main-playlist:reset --confirm <host>",
  "  Run from src/backend.",
].join("\n");

const SPOTIFY_PLAYLIST_ID = /^[A-Za-z0-9]{22}$/;

// The keys whose cached responses still describe the previous tracklist.
const STALE_CACHE_KEYS = [CacheKeys.MAIN_TRACKLIST];

function parse(argv: string[], positionals: number) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { confirm: { type: "string" } },
      allowPositionals: true,
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  if (parsed.positionals.length !== positionals) {
    throw new UsageError(
      positionals === 0 ? "Unexpected argument" : "Give exactly one Spotify playlist ID",
    );
  }
  return { confirm: parsed.values.confirm, positionals: parsed.positionals };
}

async function fetchFromSpotify(spotifyPlaylistId: string) {
  // Imported only once the arguments and database are checked: @/config throws at import time
  // without the full app environment, which would hide the usage message.
  const [{ fetchPlaylist }, { RedisService }] = await Promise.all([
    import("@/utils/spotify.utils"),
    import("@/lib/redis.service"),
  ]);
  // The Spotify access token is cached in Redis.
  await RedisService.connect();
  try {
    return await fetchPlaylist(spotifyPlaylistId, { fetchAllTracks: true });
  } finally {
    await RedisService.disconnect();
  }
}

// The app's Spotify client fails with HttpExceptions whose messages are fixed text, such as a
// private, missing or incomplete playlist, which the operator needs to read rather than a bare
// class name.
function refuseOnHttpError(fetchPlaylist: FetchPlaylist): FetchPlaylist {
  return async (spotifyPlaylistId) => {
    try {
      return await fetchPlaylist(spotifyPlaylistId);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      if (error instanceof Error && typeof status === "number") {
        throw new OperatorError(
          `Fetching the playlist failed (${status}); nothing was written: ${error.message}`,
        );
      }
      throw error;
    }
  };
}

function formatLoadSummary(spotifyPlaylistId: string, summary: LoadSummary): string {
  return [
    `Loaded Spotify playlist ${spotifyPlaylistId} into the main playlist (id ${summary.playlistId})`,
    `  Tracks: ${summary.tracks}`,
    `  Positions: ${summary.positions}`,
    `  Tracks without a preview: ${summary.withoutPreview}`,
    `  Reset recorded at: ${summary.resetAt.toISOString()}`,
    "Delete these cache keys so players see the new list:",
    ...STALE_CACHE_KEYS.map((key) => `  ${key}`),
  ].join("\n");
}

async function withDatabase(
  confirm: string | undefined,
  fn: (database: DirectDatabase) => Promise<void>,
) {
  const database = openDirectDatabase(confirm);
  console.log(`Target: ${database.host}/${database.database}`);
  try {
    await fn(database);
  } finally {
    await database.close();
  }
}

export function runLoad(
  argv: string[],
  fetchPlaylist: FetchPlaylist = fetchFromSpotify,
): Promise<number> {
  return runCommand(LOAD_USAGE, async () => {
    const { confirm, positionals } = parse(argv, 1);
    const [spotifyPlaylistId] = positionals;
    if (!SPOTIFY_PLAYLIST_ID.test(spotifyPlaylistId)) {
      throw new UsageError("A Spotify playlist ID is 22 letters and digits");
    }
    await withDatabase(confirm, async ({ db }) => {
      const summary = await loadMainPlaylist(
        db,
        spotifyPlaylistId,
        refuseOnHttpError(fetchPlaylist),
      );
      console.log(formatLoadSummary(spotifyPlaylistId, summary));
    });
  });
}

export function runReset(argv: string[]): Promise<number> {
  return runCommand(RESET_USAGE, async () => {
    const { confirm } = parse(argv, 0);
    await withDatabase(confirm, async ({ db }) => {
      const { playlistId, resetAt } = await resetMainPlaylist(db);
      console.log(
        `Recorded a reset on the main playlist (id ${playlistId}) at ${resetAt.toISOString()}`,
      );
    });
  });
}
