import { eq, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/registry";
import { tracks } from "@/db/schema";

/** A track as Spotify describes it; availability is learned by scraping, never supplied. */
export type TrackInput = Omit<typeof tracks.$inferInsert, "id" | "previewUnavailable">;

export type TrackRef = Pick<typeof tracks.$inferSelect, "id" | "spotifyId">;

// Six bound parameters per row keeps 1,000 rows far under Postgres's 65,535-parameter cap.
const UPSERT_CHUNK_SIZE = 1_000;

function excluded(column: AnyPgColumn) {
  return sql`excluded.${sql.identifier(column.name)}`;
}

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
   * Inserts or refreshes tracks by Spotify ID and returns one ref per distinct ID. Large inputs
   * run as several statements, so call it inside a transaction when a partial write matters.
   */
  async upsertMany(input: TrackInput[]): Promise<TrackRef[]> {
    // A fixed row order makes concurrent upserts of overlapping playlists lock rows in the
    // same order instead of deadlocking.
    const rows = dedupeBySpotifyId(input).sort((a, b) => a.spotifyId.localeCompare(b.spotifyId));
    const refs: TrackRef[] = [];
    for (let start = 0; start < rows.length; start += UPSERT_CHUNK_SIZE) {
      const written = await this.db
        .insert(tracks)
        .values(rows.slice(start, start + UPSERT_CHUNK_SIZE))
        .onConflictDoUpdate({
          target: tracks.spotifyId,
          set: {
            spotifyExternalUrl: excluded(tracks.spotifyExternalUrl),
            song: excluded(tracks.song),
            artists: excluded(tracks.artists),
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
  }

  async markPreviewUnavailable(id: number): Promise<void> {
    await this.db
      .update(tracks)
      .set({ previewUnavailable: true, previewUrl: null })
      .where(eq(tracks.id, id));
  }

  async setPreviewUrl(id: number, url: string): Promise<void> {
    await this.db.update(tracks).set({ previewUrl: url }).where(eq(tracks.id, id));
  }
}
