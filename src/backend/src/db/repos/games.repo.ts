import { and, eq, sql } from "drizzle-orm";
import { chunks } from "@/db/batch";
import type { DbExecutor } from "@/db/registry";
import { lockPlaylist } from "@/db/repos/playlists.repo";
import { games, tracks } from "@/db/schema";

export type GameWithTrack = {
  id: number;
  gameNumber: number;
  /** "yyyy-MM-dd" */
  gameDate: string;
  /** The game's own preview, which can differ from the track's current one. */
  previewUrl: string;
  /** Index i counts finishes with score i (0-6). */
  stats: number[];
  createdAt: Date;
  spotifyId: string;
  song: string;
  artists: string[];
  albumCover: string;
  spotifyExternalUrl: string;
};

/** A game's natural key: its playlist and its number within that playlist. */
export type GameRef = { playlistId: number; gameNumber: number };

const MAX_SCORE = 6;

const gameWithTrackColumns = {
  id: games.id,
  gameNumber: games.gameNumber,
  gameDate: games.gameDate,
  previewUrl: games.previewUrl,
  stats: games.stats,
  createdAt: games.createdAt,
  spotifyId: tracks.spotifyId,
  song: tracks.song,
  artists: tracks.artists,
  albumCover: tracks.albumCover,
  spotifyExternalUrl: tracks.spotifyExternalUrl,
};

async function selectByDate(
  db: DbExecutor,
  playlistId: number,
  date: string,
): Promise<GameWithTrack | null> {
  const [row] = await db
    .select(gameWithTrackColumns)
    .from(games)
    .innerJoin(tracks, eq(tracks.id, games.trackId))
    .where(and(eq(games.playlistId, playlistId), eq(games.gameDate, date)));
  return row ?? null;
}

export class GamesRepo {
  constructor(private readonly db: DbExecutor) {}

  getByDate(playlistId: number, date: string): Promise<GameWithTrack | null> {
    return selectByDate(this.db, playlistId, date);
  }

  /** Creates the playlist's next-numbered game for `date`, or returns the one that already exists. */
  insertOrGet(
    playlistId: number,
    date: string,
    trackId: number,
    previewUrl: string,
  ): Promise<{ game: GameWithTrack; created: boolean }> {
    return this.db.transaction(async (tx) => {
      // Under Read Committed, concurrent inserts for different dates would all compute the same
      // MAX + 1, and ON CONFLICT covers only the date, so all but one would violate
      // games_playlist_number. Holding the playlist row makes each INSERT start after the
      // previous one commits, so it sees that game's number.
      await lockPlaylist(tx, playlistId);

      const inserted = await tx
        .insert(games)
        .values({
          playlistId,
          gameNumber: sql`(SELECT COALESCE(MAX(${games.gameNumber}), 0) + 1 FROM ${games} WHERE ${games.playlistId} = ${playlistId})`,
          gameDate: date,
          trackId,
          previewUrl,
          // The statement's time, not the transaction's start, which can precede a wait for the
          // lock; a reset recorded during that wait must sort before this game.
          createdAt: sql`clock_timestamp()`,
        })
        .onConflictDoNothing({ target: [games.playlistId, games.gameDate] })
        .returning({ id: games.id });

      const game = await selectByDate(tx, playlistId, date);
      if (!game) {
        throw new Error(`No game for playlist ${playlistId} on ${date} after insert`);
      }
      return { game, created: inserted.length > 0 };
    });
  }

  /** Counts one finish with `score`; returns false when the playlist has no game on `date`. */
  async incrementStats(playlistId: number, date: string, score: number): Promise<boolean> {
    // Postgres extends an array when assigned past its bounds, padding with NULLs, and NULL + 1
    // stays NULL, so a bad score would corrupt the row instead of failing.
    if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE) {
      throw new RangeError(`Score must be an integer from 0 to ${MAX_SCORE}, got ${score}`);
    }
    const stats = sql.identifier(games.stats.name);
    const index = sql`${score}::int + 1`;
    const result = await this.db.execute(sql`
      UPDATE ${games} SET ${stats}[${index}] = ${stats}[${index}] + 1
      WHERE ${games.playlistId} = ${playlistId} AND ${games.gameDate} = ${date}
      RETURNING ${games.id}
    `);
    return result.rows.length > 0;
  }

  /**
   * Finds the game ID for each (playlist, game number) that exists; unknown pairs are omitted. One
   * statement per chunk, however many playlists the pairs span.
   */
  async idsByNumber(refs: GameRef[]): Promise<(GameRef & { id: number })[]> {
    const found: (GameRef & { id: number })[] = [];
    for (const [, chunk] of chunks(refs)) {
      const wanted = sql.join(
        chunk.map((ref) => sql`(${ref.playlistId}::bigint, ${ref.gameNumber}::int)`),
        sql`, `,
      );
      found.push(
        ...(await this.db
          .select({ id: games.id, playlistId: games.playlistId, gameNumber: games.gameNumber })
          .from(games)
          .where(sql`(${games.playlistId}, ${games.gameNumber}) IN (VALUES ${wanted})`)),
      );
    }
    return found;
  }
}
