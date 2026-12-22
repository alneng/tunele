import { and, asc, count, eq, gte, inArray, max, notExists, sql } from "drizzle-orm";
import { chunks, excluded } from "@/db/batch";
import type { DbExecutor } from "@/db/registry";
import { games, playlistResets, playlists, playlistTracks, tracks } from "@/db/schema";

export type Playlist = typeof playlists.$inferSelect;

// Keyed by executor so a transaction, or a script bound to another database, never sees an ID
// another connection read. Only a found ID is kept, so a main row created after a miss is still
// picked up.
let mainPlaylistIds = new WeakMap<DbExecutor, number>();

export function clearMainPlaylistIdMemo() {
  mainPlaylistIds = new WeakMap();
}

const candidateTrackColumns = {
  id: tracks.id,
  spotifyId: tracks.spotifyId,
  previewUrl: tracks.previewUrl,
  previewUnavailable: tracks.previewUnavailable,
  song: tracks.song,
  artists: tracks.artists,
  albumCover: tracks.albumCover,
  spotifyExternalUrl: tracks.spotifyExternalUrl,
};

export type CandidateTrack = Pick<typeof tracks.$inferSelect, keyof typeof candidateTrackColumns>;

/**
 * Locks the playlist row until the transaction ends, serializing everything that reads and then
 * writes the playlist's tracks, resets or games. Returns false when the playlist doesn't exist.
 */
export async function lockPlaylist(tx: DbExecutor, playlistId: number): Promise<boolean> {
  const [locked] = await tx
    .select({ id: playlists.id })
    .from(playlists)
    .where(eq(playlists.id, playlistId))
    .for("update");
  return locked !== undefined;
}

// clock_timestamp(), not now(): now() is the transaction's start, which can precede a lock wait,
// so a reset recorded after waiting on another request's game would sort before that game.
function insertReset(db: DbExecutor, playlistId: number, snapshotId: string | null) {
  return db
    .insert(playlistResets)
    .values({ playlistId, resetAt: sql`clock_timestamp()`, spotifySnapshotId: snapshotId });
}

/**
 * Every playlist position whose track can be picked: its preview is not known to be missing, and
 * no game in this playlist used it at or after the latest reset. A track at two positions yields
 * two rows. This is the single definition of eligibility; anything that reasons about which
 * tracks are playable should run this query.
 */
export function eligiblePositionsQuery(db: DbExecutor, playlistId: number) {
  const latestReset = db
    .select({ resetAt: max(playlistResets.resetAt) })
    .from(playlistResets)
    .where(eq(playlistResets.playlistId, playlistId));

  return db
    .select({ position: playlistTracks.position, trackId: playlistTracks.trackId })
    .from(playlistTracks)
    .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
    .where(
      and(
        eq(playlistTracks.playlistId, playlistId),
        eq(tracks.previewUnavailable, false),
        notExists(
          db
            .select({ one: sql`1` })
            .from(games)
            .where(
              and(
                eq(games.playlistId, playlistId),
                eq(games.trackId, playlistTracks.trackId),
                // >= so a game created on the reset instant still counts as played.
                gte(games.createdAt, sql`COALESCE((${latestReset}), '-infinity'::timestamptz)`),
              ),
            ),
        ),
      ),
    );
}

// Aborts the pick transaction, discarding any reset it recorded, when nothing is playable.
class NothingPlayable extends Error {}

export class PlaylistsRepo {
  constructor(private readonly db: DbExecutor) {}

  async getMainPlaylistId(): Promise<number | null> {
    const memo = mainPlaylistIds.get(this.db);
    if (memo !== undefined) return memo;
    const [row] = await this.db
      .select({ id: playlists.id })
      .from(playlists)
      .where(eq(playlists.source, "main"));
    if (row) mainPlaylistIds.set(this.db, row.id);
    return row?.id ?? null;
  }

  async getBySpotifyId(spotifyPlaylistId: string): Promise<Playlist | null> {
    const [row] = await this.db
      .select()
      .from(playlists)
      .where(eq(playlists.spotifyPlaylistId, spotifyPlaylistId));
    return row ?? null;
  }

  /** Maps each Spotify playlist ID that is stored to its playlist ID; unknown IDs are omitted. */
  async idsBySpotifyId(spotifyPlaylistIds: string[]): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    for (const [, chunk] of chunks(spotifyPlaylistIds)) {
      const rows = await this.db
        .select({ id: playlists.id, spotifyPlaylistId: playlists.spotifyPlaylistId })
        .from(playlists)
        .where(inArray(playlists.spotifyPlaylistId, chunk));
      // playlists_source_check guarantees a Spotify playlist has an ID.
      for (const row of rows) found.set(row.spotifyPlaylistId!, row.id);
    }
    return found;
  }

  /** Creates the playlist, or updates its snapshot when a concurrent request created it first. */
  async create(spotifyPlaylistId: string, snapshotId: string): Promise<Playlist> {
    const [row] = await this.db
      .insert(playlists)
      .values({ source: "spotify", spotifyPlaylistId, spotifySnapshotId: snapshotId })
      .onConflictDoUpdate({
        target: playlists.spotifyPlaylistId,
        set: { spotifySnapshotId: excluded(playlists.spotifySnapshotId) },
      })
      .returning();
    return row;
  }

  async updateSnapshotId(id: number, snapshotId: string): Promise<void> {
    await this.db
      .update(playlists)
      .set({ spotifySnapshotId: snapshotId })
      .where(eq(playlists.id, id));
  }

  async countTracks(id: number): Promise<number> {
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(playlistTracks)
      .where(eq(playlistTracks.playlistId, id));
    return n;
  }

  /**
   * Draws one eligible track at random. When none is eligible and `resetAllowed` is set, records a
   * single reset and draws again; if that still finds nothing, the reset is rolled back and the
   * result is null. Makes no network calls, so the transaction stays short.
   */
  async pickCandidate(
    id: number,
    resetAllowed: boolean,
  ): Promise<{ track: CandidateTrack; didReset: boolean } | null> {
    try {
      return await this.db.transaction(async (tx) => {
        // Concurrent exhausted picks then record one reset between them, not one each.
        if (!(await lockPlaylist(tx, id))) throw new NothingPlayable();

        const draw = async () => {
          const eligible = eligiblePositionsQuery(tx, id).as("eligible");
          const [track] = await tx
            .select(candidateTrackColumns)
            .from(eligible)
            .innerJoin(tracks, eq(tracks.id, eligible.trackId))
            .orderBy(sql`random()`)
            .limit(1);
          return track;
        };

        const track = await draw();
        if (track) return { track, didReset: false };
        if (!resetAllowed) throw new NothingPlayable();

        await insertReset(tx, id, null);
        const afterReset = await draw();
        if (!afterReset) throw new NothingPlayable();
        return { track: afterReset, didReset: true };
      });
    } catch (error) {
      if (error instanceof NothingPlayable) return null;
      throw error;
    }
  }

  async replaceTracks(id: number, trackIds: number[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Without the lock, a concurrent replace's DELETE misses rows this one inserts, and its
      // INSERT then collides on the position key.
      await lockPlaylist(tx, id);
      await tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, id));
      for (const [start, chunk] of chunks(trackIds)) {
        await tx
          .insert(playlistTracks)
          .values(chunk.map((trackId, i) => ({ playlistId: id, position: start + i, trackId })));
      }
    });
  }

  async listTracks(id: number): Promise<{ song: string; artists: string[] }[]> {
    return this.db
      .select({ song: tracks.song, artists: tracks.artists })
      .from(playlistTracks)
      .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
      .where(eq(playlistTracks.playlistId, id))
      .orderBy(asc(playlistTracks.position));
  }

  async recordReset(id: number, snapshotId: string | null): Promise<void> {
    await insertReset(this.db, id, snapshotId);
  }
}
