import { withTransaction } from "@/db";
import type { Playlist } from "@/db/repos/playlists.repo";
import Logger from "@/lib/logger";
import { RedisService } from "@/lib/redis.service";
import type { SpotifyPlaylist } from "@/schemas/spotify.schemas";
import { spotifyTrackInputs } from "@/transformers/spotify.transformers";
import { IncompletePlaylistException } from "@/utils/errors.utils";
import { CacheKeys } from "@/utils/redis.utils";
import { fetchPlaylist } from "@/utils/spotify.utils";

/**
 * Stores the Spotify playlist's current tracks and snapshot, creating the playlist when `existing`
 * is null. Game history and the latest reset are kept, so tracks played since that reset stay
 * played. When Spotify returns only some of the tracks, `existing` is returned unchanged.
 *
 * @throws IncompletePlaylistException if Spotify returns only some of a new playlist's tracks
 */
export async function refreshPlaylist(
  spotifyPlaylistId: string,
  existing: Playlist | null,
): Promise<Playlist> {
  let response: SpotifyPlaylist;
  try {
    response = await fetchPlaylist(spotifyPlaylistId, { fetchAllTracks: true });
  } catch (error) {
    if (!(error instanceof IncompletePlaylistException)) throw error;
    Logger.warn("Did not store an incomplete Spotify playlist", {
      spotifyPlaylistId,
      playlistId: existing?.id,
    });
    if (!existing) throw error;
    // The old snapshot ID stays with the old tracks, so a later request tries the refresh again.
    return existing;
  }
  const inputs = spotifyTrackInputs(response.tracks.items);
  const snapshotId = response.snapshot_id;

  const playlist = await withTransaction(async (tx) => {
    const refs = await tx.tracks.upsertMany(inputs);
    const idBySpotifyId = new Map(refs.map((ref) => [ref.spotifyId, ref.id]));
    const trackIds = inputs.map((input) => {
      const id = idBySpotifyId.get(input.spotifyId);
      if (id === undefined) throw new Error(`No track row for Spotify ID ${input.spotifyId}`);
      return id;
    });

    let playlist: Playlist;
    if (existing) {
      await tx.playlists.updateSnapshotId(existing.id, snapshotId);
      playlist = { ...existing, spotifySnapshotId: snapshotId };
    } else {
      playlist = await tx.playlists.create(spotifyPlaylistId, snapshotId);
    }
    await tx.playlists.replaceTracks(playlist.id, trackIds);
    return playlist;
  });

  // Only after commit: a read between an earlier delete and the commit would re-cache the old list.
  // A failure here must not fail the request: a retry would see the new snapshot and skip the
  // refresh, so the error would buy nothing.
  try {
    await RedisService.delete(CacheKeys.PLAYLIST_TRACKLIST(spotifyPlaylistId));
  } catch {
    // Nothing to add to RedisService's own log.
  }
  return playlist;
}
