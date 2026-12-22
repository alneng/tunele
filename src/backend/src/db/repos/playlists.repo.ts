import { and, asc, count, eq, gte, max, notExists, sql } from "drizzle-orm";
import { games, playlistResets, playlists, playlistTracks, tracks } from "@/db/schema";
import type { DbExecutor } from "@/db/registry";

// Postgres caps a statement at 65,535 bound parameters; each position row binds three.
const INSERT_CHUNK_SIZE = 1000;

// Only a found id is kept, so a main row created after a miss is still picked up.
let mainPlaylistIdMemo: number | null = null;

export function clearMainPlaylistIdMemo() {
  mainPlaylistIdMemo = null;
}

export type CandidateTrack = Pick<
  typeof tracks.$inferSelect,
  | "id"
  | "spotifyId"
  | "previewUrl"
  | "previewUnavailable"
  | "song"
  | "artists"
  | "albumCover"
  | "spotifyExternalUrl"
>;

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

// Thrown inside the pick transaction to roll back a reset that did not make anything playable.
class NothingPlayable extends Error {}

export class PlaylistsRepo {
  constructor(private readonly db: DbExecutor) {}

  async getMainPlaylistId(): Promise<number | null> {
    if (mainPlaylistIdMemo !== null) return mainPlaylistIdMemo;
    const [row] = await this.db
      .select({ id: playlists.id })
      .from(playlists)
      .where(eq(playlists.source, "main"));
    if (row) mainPlaylistIdMemo = row.id;
    return row?.id ?? null;
  }

  async getBySpotifyId(spotifyPlaylistId: string) {
    const [row] = await this.db
      .select()
      .from(playlists)
      .where(eq(playlists.spotifyPlaylistId, spotifyPlaylistId));
    return row ?? null;
  }

  async create(spotifyPlaylistId: string, snapshotId: string) {
    const [row] = await this.db
      .insert(playlists)
      .values({ source: "spotify", spotifyPlaylistId, spotifySnapshotId: snapshotId })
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
        // Serializes picks and resets per playlist, so concurrent exhaustion records one reset.
        const [locked] = await tx
          .select({ id: playlists.id })
          .from(playlists)
          .where(eq(playlists.id, id))
          .for("update");
        if (!locked) throw new NothingPlayable();

        const draw = async () => {
          const eligible = eligiblePositionsQuery(tx, id).as("eligible");
          const [track] = await tx
            .select({
              id: tracks.id,
              spotifyId: tracks.spotifyId,
              previewUrl: tracks.previewUrl,
              previewUnavailable: tracks.previewUnavailable,
              song: tracks.song,
              artists: tracks.artists,
              albumCover: tracks.albumCover,
              spotifyExternalUrl: tracks.spotifyExternalUrl,
            })
            .from(eligible)
            .innerJoin(tracks, eq(tracks.id, eligible.trackId))
            .orderBy(sql`random()`)
            .limit(1);
          return track;
        };

        const track = await draw();
        if (track) return { track, didReset: false };
        if (!resetAllowed) throw new NothingPlayable();

        await tx
          .insert(playlistResets)
          .values({ playlistId: id, resetAt: sql`now()`, spotifySnapshotId: null });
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
    // A savepoint when the caller already holds a transaction; either way no partial list survives.
    await this.db.transaction(async (tx) => {
      await tx.delete(playlistTracks).where(eq(playlistTracks.playlistId, id));
      for (let start = 0; start < trackIds.length; start += INSERT_CHUNK_SIZE) {
        const rows = trackIds
          .slice(start, start + INSERT_CHUNK_SIZE)
          .map((trackId, i) => ({ playlistId: id, position: start + i, trackId }));
        await tx.insert(playlistTracks).values(rows);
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
    await this.db
      .insert(playlistResets)
      .values({ playlistId: id, resetAt: sql`now()`, spotifySnapshotId: snapshotId });
  }
}
