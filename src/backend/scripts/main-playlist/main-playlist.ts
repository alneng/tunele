import { and, countDistinct, eq, isNull, max, sql } from "drizzle-orm";
import { excluded } from "@/db/batch";
import { lockPlaylist } from "@/db/repos/playlists.repo";
import { buildRepos, type DbExecutor, type Repos } from "@/db/registry";
import { playlistResets, playlists, playlistTracks, tracks } from "@/db/schema";
import { spotifyTrackInputs } from "@/transformers/spotify.transformers";
import type { SpotifyPlaylistObject } from "@/types";

/** A refusal the operator can act on; the caller prints the message and exits 1. */
export class OperatorError extends Error {}

export type FetchPlaylist = (spotifyPlaylistId: string) => Promise<SpotifyPlaylistObject>;

export type LoadSummary = {
  playlistId: number;
  tracks: number;
  positions: number;
  withoutPreview: number;
  resetAt: Date;
};

export type ResetSummary = { playlistId: number; resetAt: Date };

async function findOrCreateMainPlaylist(tx: DbExecutor, repos: Repos): Promise<number> {
  const existing = await repos.playlists.getMainPlaylistId();
  if (existing !== null) return existing;
  // A no-op update instead of DO NOTHING, so a row another session created first is returned too.
  const [row] = await tx
    .insert(playlists)
    .values({ source: "main" })
    .onConflictDoUpdate({
      target: playlists.source,
      targetWhere: sql`${playlists.source} = 'main'`,
      set: { source: excluded(playlists.source) },
    })
    .returning({ id: playlists.id });
  return row.id;
}

// Read back rather than taken from the client clock, which can drift from the database's.
async function latestResetAt(tx: DbExecutor, playlistId: number): Promise<Date> {
  const [row] = await tx
    .select({ resetAt: max(playlistResets.resetAt) })
    .from(playlistResets)
    .where(eq(playlistResets.playlistId, playlistId));
  if (!row?.resetAt) throw new Error(`No reset recorded for playlist ${playlistId}`);
  return row.resetAt;
}

async function countTracksWithoutPreview(tx: DbExecutor, playlistId: number): Promise<number> {
  const [{ n }] = await tx
    .select({ n: countDistinct(playlistTracks.trackId) })
    .from(playlistTracks)
    .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
    .where(and(eq(playlistTracks.playlistId, playlistId), isNull(tracks.previewUrl)));
  return n;
}

/**
 * Replaces the main playlist's tracks with a Spotify playlist's and records a reset, so every
 * track in the new list is unplayed. Games already played keep their tracks and history.
 */
export async function loadMainPlaylist(
  db: DbExecutor,
  spotifyPlaylistId: string,
  fetchPlaylist: FetchPlaylist,
): Promise<LoadSummary> {
  // Fetched before the transaction opens, so a slow Spotify never holds the playlist lock.
  const response = await fetchPlaylist(spotifyPlaylistId);
  const { items, total } = response.tracks;
  // A failed page comes back as no items rather than an error, and loading the rest would
  // silently drop those tracks from the main game.
  if (items.length < total) {
    throw new OperatorError(
      `Spotify returned ${items.length} of ${total} items; nothing was written, try again`,
    );
  }
  const inputs = spotifyTrackInputs(items);
  if (inputs.length === 0) {
    // With no tracks, every daily pick on the main game would fail.
    throw new OperatorError(
      `Spotify playlist ${spotifyPlaylistId} has no playable tracks; nothing was written`,
    );
  }

  return db.transaction(async (tx) => {
    const repos = buildRepos(tx);
    const playlistId = await findOrCreateMainPlaylist(tx, repos);
    const refs = await repos.tracks.upsertMany(inputs);
    const idBySpotifyId = new Map(refs.map((ref) => [ref.spotifyId, ref.id]));
    const trackIds = inputs.map((input) => {
      const id = idBySpotifyId.get(input.spotifyId);
      if (id === undefined) throw new Error(`No track row for Spotify ID ${input.spotifyId}`);
      return id;
    });

    await repos.playlists.replaceTracks(playlistId, trackIds);
    await repos.playlists.recordReset(playlistId, null);

    return {
      playlistId,
      tracks: refs.length,
      positions: trackIds.length,
      withoutPreview: await countTracksWithoutPreview(tx, playlistId),
      resetAt: await latestResetAt(tx, playlistId),
    };
  });
}

/** Records a reset on the main playlist, so every track in it counts as unplayed again. */
export async function resetMainPlaylist(db: DbExecutor): Promise<ResetSummary> {
  return db.transaction(async (tx) => {
    const repos = buildRepos(tx);
    const playlistId = await repos.playlists.getMainPlaylistId();
    if (playlistId === null) {
      throw new OperatorError("There is no main playlist to reset; load one first");
    }
    // Held until commit, so no other reset can land between this one and reading it back.
    await lockPlaylist(tx, playlistId);
    await repos.playlists.recordReset(playlistId, null);
    return { playlistId, resetAt: await latestResetAt(tx, playlistId) };
  });
}
