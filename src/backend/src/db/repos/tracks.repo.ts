import { and, eq, sql } from "drizzle-orm";
import { chunks, excluded } from "@/db/batch";
import type { DbExecutor } from "@/db/registry";
import { tracks } from "@/db/schema";

/** A track as Spotify describes it; availability is learned by scraping, never supplied. */
export type TrackInput = Omit<typeof tracks.$inferInsert, "id" | "previewUnavailable">;

export type TrackRef = Pick<typeof tracks.$inferSelect, "id" | "spotifyId">;

// Postgres rejects an upsert that touches one row twice, so each Spotify ID goes in once.
// Repeats come from a single playlist fetch and carry the same metadata, so the first copy
// wins, except that a preview from any copy beats none.
function dedupeBySpotifyId(input: TrackInput[]) {
  const bySpotifyId = new Map<string, TrackInput>();
  for (const track of input) {
    const kept = bySpotifyId.get(track.spotifyId);
    if (!kept) {
      bySpotifyId.set(track.spotifyId, track);
    } else if (!kept.previewUrl && track.previewUrl) {
      bySpotifyId.set(track.spotifyId, { ...kept, previewUrl: track.previewUrl });
    }
  }
  return [...bySpotifyId.values()];
}

export class TracksRepo {
  constructor(private readonly db: DbExecutor) {}

  /**
   * Inserts tracks by Spotify ID, refreshing a stored track's cover, URL and missing preview but
   * keeping its song and artists. Returns one ref per distinct ID.
   */
  upsertMany(input: TrackInput[]): Promise<TrackRef[]> {
    // Copy only the known columns, so a stray key on an input object never reaches the insert.
    const rows = dedupeBySpotifyId(input)
      .map(({ spotifyId, spotifyExternalUrl, song, artists, albumCover, previewUrl }) => ({
        spotifyId,
        spotifyExternalUrl,
        song,
        artists,
        albumCover,
        previewUrl,
      }))
      // A fixed row order makes concurrent upserts of overlapping playlists lock rows in the
      // same order instead of deadlocking.
      .sort((a, b) => a.spotifyId.localeCompare(b.spotifyId));
    if (rows.length === 0) return Promise.resolve([]);

    return this.db.transaction(async (tx) => {
      const refs: TrackRef[] = [];
      for (const [, chunk] of chunks(rows)) {
        const written = await tx
          .insert(tracks)
          .values(chunk)
          .onConflictDoUpdate({
            target: tracks.spotifyId,
            // song and artists stay as first stored. Players answer by picking a song from a
            // playlist's tracklist, which is cached per playlist; renaming a shared track would
            // leave other playlists' cached lists without a matching answer.
            set: {
              spotifyExternalUrl: excluded(tracks.spotifyExternalUrl),
              albumCover: excluded(tracks.albumCover),
              // An unavailable track stays unavailable, and tracks_preview_check forbids it a
              // preview, so a plain COALESCE would fail the whole statement.
              previewUrl: sql`CASE WHEN ${tracks.previewUnavailable} THEN NULL ELSE COALESCE(${tracks.previewUrl}, ${excluded(tracks.previewUrl)}) END`,
            },
          })
          .returning({ id: tracks.id, spotifyId: tracks.spotifyId });
        refs.push(...written);
      }
      return refs;
    });
  }

  async markPreviewUnavailable(id: number): Promise<void> {
    await this.db
      .update(tracks)
      .set({ previewUnavailable: true, previewUrl: null })
      .where(eq(tracks.id, id));
  }

  async setPreviewUrl(id: number, url: string): Promise<void> {
    // Tracks are shared across playlists, so another request may have marked this one
    // unavailable since it was picked; leave that verdict alone rather than break the CHECK.
    await this.db
      .update(tracks)
      .set({ previewUrl: url })
      .where(and(eq(tracks.id, id), eq(tracks.previewUnavailable, false)));
  }
}
