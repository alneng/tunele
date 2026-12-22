import { playlistResets, playlists, playlistTracks } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { nextNumber, spotifyLikeId } from "@test/factories/ids";

type NewPlaylist = typeof playlists.$inferInsert;
type NewPlaylistReset = typeof playlistResets.$inferInsert;

/** A custom (Spotify) playlist; use setupMainPlaylist for the main one. */
export async function makePlaylist(overrides: Partial<NewPlaylist> = {}) {
  const [row] = await getTestDb()
    .insert(playlists)
    .values({ source: "spotify", spotifyPlaylistId: spotifyLikeId("pl"), ...overrides })
    .returning();
  return row;
}

export async function makePlaylistTrack(playlistId: number, position: number, trackId: number) {
  const [row] = await getTestDb()
    .insert(playlistTracks)
    .values({ playlistId, position, trackId })
    .returning();
  return row;
}

export async function makePlaylistReset(
  playlistId: number,
  overrides: Partial<NewPlaylistReset> = {},
) {
  const [row] = await getTestDb()
    .insert(playlistResets)
    .values({
      playlistId,
      resetAt: new Date(Date.UTC(2024, 0, 1) + nextNumber() * 1000),
      ...overrides,
    })
    .returning();
  return row;
}
