import { count, eq, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import {
  gamePlays,
  games,
  playlistResets,
  playlists,
  playlistTracks,
  sessions,
  tracks,
  users,
} from "@/db/schema";
import { getTestDb, tableNames, truncateAll } from "@test/helpers/pg";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame, makeGamePlay } from "@test/factories/games";
import { makePlaylist, makePlaylistReset, makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";
import { makeSession, makeUser } from "@test/factories/users";

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

type PgError = { code?: string; constraint?: string };

// Drizzle wraps the driver error; the SQLSTATE and constraint name live on its cause.
async function rejection(statement: Promise<unknown>): Promise<PgError> {
  try {
    await statement;
  } catch (error) {
    return ((error as { cause?: unknown }).cause ?? error) as PgError;
  }
  throw new Error("Expected the statement to be rejected");
}

async function countRows(table: PgTable) {
  const [{ n }] = await getTestDb().select({ n: count() }).from(table);
  return n;
}

async function makeGameRefs() {
  return { playlistId: (await makePlaylist()).id, trackId: (await makeTrack()).id };
}

describe("schema constraints", () => {
  it.each([
    {
      constraint: "tracks_preview_check",
      case: "an unavailable track with a preview",
      violate: () => makeTrack({ previewUnavailable: true, previewUrl: "https://p.scdn.co/x" }),
    },
    {
      constraint: "playlists_source_check",
      case: "a main playlist with a Spotify ID",
      violate: () =>
        getTestDb()
          .insert(playlists)
          .values({ source: "main", spotifyPlaylistId: "x".repeat(22) }),
    },
    {
      constraint: "playlists_source_check",
      case: "a Spotify playlist without an ID",
      violate: () =>
        getTestDb().insert(playlists).values({ source: "spotify", spotifyPlaylistId: null }),
    },
  ])("$constraint rejects $case", async ({ constraint, violate }) => {
    expect(await rejection(violate())).toMatchObject({ code: CHECK_VIOLATION, constraint });
  });

  it.each([
    {
      constraint: "playlists_one_main",
      violate: async () => {
        await setupMainPlaylist();
        return setupMainPlaylist();
      },
    },
    {
      constraint: "tracks_spotify_id_unique",
      violate: async () => {
        const track = await makeTrack();
        return makeTrack({ spotifyId: track.spotifyId });
      },
    },
    {
      constraint: "playlists_spotify_playlist_id_unique",
      violate: async () => {
        const playlist = await makePlaylist();
        return makePlaylist({ spotifyPlaylistId: playlist.spotifyPlaylistId });
      },
    },
    {
      constraint: "playlist_tracks_playlist_id_position_pk",
      violate: async () => {
        const { playlistId, trackId } = await makeGameRefs();
        await makePlaylistTrack(playlistId, 0, trackId);
        return makePlaylistTrack(playlistId, 0, (await makeTrack()).id);
      },
    },
    {
      constraint: "playlist_resets_uniq",
      violate: async () => {
        const playlist = await makePlaylist();
        const reset = await makePlaylistReset(playlist.id);
        return makePlaylistReset(playlist.id, { resetAt: reset.resetAt });
      },
    },
    {
      constraint: "games_playlist_date",
      violate: async () => {
        const refs = await makeGameRefs();
        const game = await makeGame(refs);
        return makeGame(refs, { gameDate: game.gameDate });
      },
    },
    {
      constraint: "games_playlist_number",
      violate: async () => {
        const refs = await makeGameRefs();
        const game = await makeGame(refs);
        return makeGame(refs, { gameNumber: game.gameNumber });
      },
    },
    {
      constraint: "game_plays_user_game",
      violate: async () => {
        const user = await makeUser();
        const refs = await makeGameRefs();
        const game = await makeGame(refs);
        await makeGamePlay({ userSub: user.googleSub, gameId: game.id });
        return makeGamePlay({ userSub: user.googleSub, gameId: game.id });
      },
    },
  ])("$constraint rejects a duplicate", async ({ constraint, violate }) => {
    expect(await rejection(violate())).toMatchObject({ code: UNIQUE_VIOLATION, constraint });
  });

  it.each([
    {
      constraint: "sessions_user_sub_users_google_sub_fk",
      violate: () => makeSession("no-such-user"),
    },
    {
      constraint: "game_plays_user_sub_users_google_sub_fk",
      violate: async () => {
        const game = await makeGame(await makeGameRefs());
        return makeGamePlay({ userSub: "no-such-user", gameId: game.id });
      },
    },
    {
      constraint: "game_plays_game_id_games_id_fk",
      violate: async () => makeGamePlay({ userSub: (await makeUser()).googleSub, gameId: 999 }),
    },
    {
      constraint: "games_playlist_id_playlists_id_fk",
      violate: async () => makeGame({ playlistId: 999, trackId: (await makeTrack()).id }),
    },
    {
      constraint: "games_track_id_tracks_id_fk",
      violate: async () => makeGame({ playlistId: (await makePlaylist()).id, trackId: 999 }),
    },
    {
      constraint: "playlist_tracks_playlist_id_playlists_id_fk",
      violate: async () => makePlaylistTrack(999, 0, (await makeTrack()).id),
    },
    {
      constraint: "playlist_tracks_track_id_tracks_id_fk",
      violate: async () => makePlaylistTrack((await makePlaylist()).id, 0, 999),
    },
    {
      constraint: "playlist_resets_playlist_id_playlists_id_fk",
      violate: () => makePlaylistReset(999),
    },
  ])("$constraint rejects an orphan", async ({ constraint, violate }) => {
    expect(await rejection(violate())).toMatchObject({ code: FOREIGN_KEY_VIOLATION, constraint });
  });

  it.each([
    {
      constraint: "playlist_tracks_track_id_tracks_id_fk",
      reference: async (trackId: number) =>
        makePlaylistTrack((await makePlaylist()).id, 0, trackId),
    },
    {
      constraint: "games_track_id_tracks_id_fk",
      reference: async (trackId: number) =>
        makeGame({ playlistId: (await makePlaylist()).id, trackId }),
    },
  ])(
    "$constraint keeps a referenced track from being deleted",
    async ({ constraint, reference }) => {
      const track = await makeTrack();
      await reference(track.id);

      expect(
        await rejection(getTestDb().delete(tracks).where(eq(tracks.id, track.id))),
      ).toMatchObject({ code: FOREIGN_KEY_VIOLATION, constraint });
    },
  );

  it("accepts the same track at two positions of one playlist", async () => {
    const playlist = await makePlaylist();
    const track = await makeTrack();
    await makePlaylistTrack(playlist.id, 0, track.id);
    await makePlaylistTrack(playlist.id, 1, track.id);

    expect(await countRows(playlistTracks)).toBe(2);
  });

  it("cascades deletes from playlists to their games and plays, and from users to sessions", async () => {
    const user = await makeUser();
    await makeSession(user.googleSub);
    const { playlistId, trackId } = await makeGameRefs();
    await makePlaylistTrack(playlistId, 0, trackId);
    await makePlaylistReset(playlistId);
    const game = await makeGame({ playlistId, trackId });
    await makeGamePlay({ userSub: user.googleSub, gameId: game.id });

    await getTestDb().delete(playlists).where(eq(playlists.id, playlistId));
    expect(await countRows(playlistTracks)).toBe(0);
    expect(await countRows(playlistResets)).toBe(0);
    expect(await countRows(games)).toBe(0);
    expect(await countRows(gamePlays)).toBe(0);
    expect(await countRows(sessions)).toBe(1);

    const otherGame = await makeGame(await makeGameRefs());
    await makeGamePlay({ userSub: user.googleSub, gameId: otherGame.id });

    await getTestDb().delete(users).where(eq(users.googleSub, user.googleSub));
    expect(await countRows(sessions)).toBe(0);
    expect(await countRows(gamePlays)).toBe(0);
  });

  it("truncateAll empties every table in the database and restarts IDs", async () => {
    const user = await makeUser();
    await makeSession(user.googleSub);
    const refs = await makeGameRefs();
    await makePlaylistTrack(refs.playlistId, 0, refs.trackId);
    await makePlaylistReset(refs.playlistId);
    const game = await makeGame(refs);
    await makeGamePlay({ userSub: user.googleSub, gameId: game.id });

    await truncateAll();

    const { rows } = await getTestDb().execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const catalogTables = rows.map((row) => row.table_name);
    // The helper truncates what the schema module exports; a migrated table it doesn't export
    // would be skipped, so the two lists must match.
    expect([...tableNames].sort()).toEqual([...catalogTables].sort());

    const rowCounts: Record<string, number> = {};
    for (const table of catalogTables) {
      const result = await getTestDb().execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`,
      );
      rowCounts[table] = result.rows[0].n;
    }
    expect(rowCounts).toEqual(Object.fromEntries(catalogTables.map((table) => [table, 0])));
    expect((await makeTrack()).id).toBe(1);
  });
});
