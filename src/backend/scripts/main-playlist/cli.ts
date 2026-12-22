import { parseArgs } from "node:util";
import { CacheKeys } from "@/utils/redis.utils";
import { type DirectDatabase, openDirectDatabase, UsageError } from "../lib/direct-db";
import {
  type FetchPlaylist,
  loadMainPlaylist,
  type LoadSummary,
  OperatorError,
  resetMainPlaylist,
} from "./main-playlist";

const LOAD_USAGE =
  "Usage: DATABASE_DIRECT_URL=<url> tsx scripts/main-playlist/load.ts <spotifyPlaylistId> --confirm <host>";
const RESET_USAGE =
  "Usage: DATABASE_DIRECT_URL=<url> tsx scripts/main-playlist/reset.ts --confirm <host>";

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

export function formatLoadSummary(spotifyPlaylistId: string, summary: LoadSummary): string {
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

async function run(usage: string, command: () => Promise<void>): Promise<number> {
  try {
    await command();
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n${usage}`);
      return 2;
    }
    if (error instanceof OperatorError) {
      console.error(error.message);
      return 1;
    }
    // Message only: an error object from pg or axios can carry the connection string or headers.
    console.error(`Failed: ${error instanceof Error ? error.message : "unknown error"}`);
    return 1;
  }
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
  return run(LOAD_USAGE, async () => {
    const { confirm, positionals } = parse(argv, 1);
    const [spotifyPlaylistId] = positionals;
    if (!SPOTIFY_PLAYLIST_ID.test(spotifyPlaylistId)) {
      throw new UsageError("A Spotify playlist ID is 22 letters and digits");
    }
    await withDatabase(confirm, async ({ db }) => {
      const summary = await loadMainPlaylist(db, spotifyPlaylistId, fetchPlaylist);
      console.log(formatLoadSummary(spotifyPlaylistId, summary));
    });
  });
}

export function runReset(argv: string[]): Promise<number> {
  return run(RESET_USAGE, async () => {
    const { confirm } = parse(argv, 0);
    await withDatabase(confirm, async ({ db }) => {
      const { playlistId, resetAt } = await resetMainPlaylist(db);
      console.log(
        `Recorded a reset on the main playlist (id ${playlistId}) at ${resetAt.toISOString()}`,
      );
    });
  });
}
