import { asc, eq } from "drizzle-orm";
import { games, playlistResets } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { makePlaylistTrack } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";

/** Creates one track per entry and lists them at consecutive positions from 0. */
export async function seedTracks(
  playlistId: number,
  trackOverrides: Parameters<typeof makeTrack>[0][],
) {
  const seeded = [];
  for (const [position, overrides] of trackOverrides.entries()) {
    const track = await makeTrack(overrides);
    await makePlaylistTrack(playlistId, position, track.id);
    seeded.push(track);
  }
  return seeded;
}

export function gamesOf(playlistId: number) {
  return getTestDb()
    .select()
    .from(games)
    .where(eq(games.playlistId, playlistId))
    .orderBy(asc(games.gameNumber));
}

export function resetsOf(playlistId: number) {
  return getTestDb()
    .select()
    .from(playlistResets)
    .where(eq(playlistResets.playlistId, playlistId))
    .orderBy(asc(playlistResets.resetAt));
}
