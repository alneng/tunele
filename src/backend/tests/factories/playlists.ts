import { playlistResets, playlists, playlistTracks } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { spotifyLikeId } from "@test/factories/ids";

type NewPlaylist = typeof playlists.$inferInsert;
type NewPlaylistReset = typeof playlistResets.$inferInsert;

let lastResetAt = 0;

// Near the current time so a reset made after a game also sorts after it, and strictly
// increasing so two resets of one playlist never share an instant.
function nextResetAt() {
  lastResetAt = Math.max(Date.now(), lastResetAt + 1);
  return new Date(lastResetAt);
}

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
      resetAt: nextResetAt(),
      ...overrides,
    })
    .returning();
  return row;
}
