import { and, eq, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/registry";
import { gamePlays, games, playlists } from "@/db/schema";
import type { GameResult, SavedGameData } from "@/types/game.types";

export type GamePlayInput = Pick<
  typeof gamePlays.$inferInsert,
  "gameId" | "score" | "hasStarted" | "hasFinished" | "guessList"
>;

export type UserGamePlay = Awaited<ReturnType<GamePlaysRepo["listByUser"]>>[number];

// Six bound parameters per row; Postgres caps a statement at 65,535.
const UPSERT_CHUNK_SIZE = 1000;

const excluded = (column: PgColumn) => sql`excluded.${sql.identifier(column.name)}`;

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
   * the incoming one is finished. Returns how many rows were inserted or replaced. Large inputs
   * span several statements, so bind the repo to a transaction when the batch must be atomic.
   */
  async upsertMany(userSub: string, plays: GamePlayInput[]): Promise<number> {
    const rows = dedupeByGame(plays).map((play) => ({ userSub, ...play }));
    let written = 0;
    for (let start = 0; start < rows.length; start += UPSERT_CHUNK_SIZE) {
      const returned = await this.db
        .insert(gamePlays)
        .values(rows.slice(start, start + UPSERT_CHUNK_SIZE))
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
  }

  listByUser(userSub: string) {
    return this.db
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
}

export function toSavedGameData(rows: UserGamePlay[]): SavedGameData {
  const data: SavedGameData = { main: [], custom: {} };
  for (const row of rows) {
    const result: GameResult = {
      id: row.gameNumber,
      score: row.score,
      hasStarted: row.hasStarted,
      hasFinished: row.hasFinished,
      guessList: row.guessList,
    };
    if (row.source === "main") {
      data.main.push(result);
    } else {
      // playlists_source_check guarantees a Spotify playlist has an ID.
      (data.custom[row.spotifyPlaylistId!] ??= []).push(result);
    }
  }
  const byId = (a: GameResult, b: GameResult) => a.id - b.id;
  data.main.sort(byId);
  for (const results of Object.values(data.custom)) results.sort(byId);
  return data;
}
