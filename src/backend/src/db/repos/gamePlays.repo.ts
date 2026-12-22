import { and, eq, sql } from "drizzle-orm";
import { chunks, excluded } from "@/db/batch";
import type { DbExecutor } from "@/db/registry";
import { gamePlays, games, playlists } from "@/db/schema";

export type GamePlayInput = Pick<
  typeof gamePlays.$inferInsert,
  "gameId" | "score" | "hasStarted" | "hasFinished" | "guessList"
>;

function selectUserGamePlays(db: DbExecutor, userSub: string) {
  return db
    .select({
      gameNumber: games.gameNumber,
      source: playlists.source,
      spotifyPlaylistId: playlists.spotifyPlaylistId,
      score: gamePlays.score,
      hasStarted: gamePlays.hasStarted,
      hasFinished: gamePlays.hasFinished,
      guessList: gamePlays.guessList,
    })
    .from(gamePlays)
    .innerJoin(games, eq(games.id, gamePlays.gameId))
    .innerJoin(playlists, eq(playlists.id, games.playlistId))
    .where(eq(gamePlays.userSub, userSub));
}

export type UserGamePlay = Awaited<ReturnType<typeof selectUserGamePlays>>[number];

// Postgres rejects an ON CONFLICT DO UPDATE that reaches the same row twice in one statement, so
// collapse duplicates first, keeping the one the merge would keep: finished beats unfinished,
// otherwise the first wins.
function dedupeByGame(plays: GamePlayInput[]): GamePlayInput[] {
  const byGame = new Map<number, GamePlayInput>();
  for (const play of plays) {
    const kept = byGame.get(play.gameId);
    if (!kept || (!kept.hasFinished && play.hasFinished)) byGame.set(play.gameId, play);
  }
  return [...byGame.values()];
}

export class GamePlaysRepo {
  constructor(private readonly db: DbExecutor) {}

  /**
   * Stores results without losing progress: a stored result is kept unless it is unfinished and
   * the incoming one is finished. Returns how many rows were inserted or replaced.
   */
  upsertMany(userSub: string, plays: GamePlayInput[]): Promise<number> {
    // Build each row from named fields so the user always comes from the caller's argument, never
    // from a key on a client-supplied object.
    const rows = dedupeByGame(plays)
      .map(({ gameId, score, hasStarted, hasFinished, guessList }) => ({
        userSub,
        gameId,
        score,
        hasStarted,
        hasFinished,
        guessList,
      }))
      // A fixed row order makes two concurrent syncs of one user lock rows in the same order
      // instead of deadlocking.
      .sort((a, b) => a.gameId - b.gameId);
    if (rows.length === 0) return Promise.resolve(0);

    return this.db.transaction(async (tx) => {
      let written = 0;
      for (const [, chunk] of chunks(rows)) {
        const returned = await tx
          .insert(gamePlays)
          .values(chunk)
          .onConflictDoUpdate({
            target: [gamePlays.userSub, gamePlays.gameId],
            set: {
              score: excluded(gamePlays.score),
              hasStarted: excluded(gamePlays.hasStarted),
              hasFinished: excluded(gamePlays.hasFinished),
              guessList: excluded(gamePlays.guessList),
            },
            setWhere: and(
              eq(gamePlays.hasFinished, false),
              sql`${excluded(gamePlays.hasFinished)} = true`,
            ),
          })
          .returning({ id: gamePlays.id });
        written += returned.length;
      }
      return written;
    });
  }

  async listByUser(userSub: string): Promise<UserGamePlay[]> {
    return selectUserGamePlays(this.db, userSub);
  }
}
