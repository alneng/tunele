import { DateTime } from "luxon";
import { gamePlays, games } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { nextNumber } from "@test/factories/ids";

type NewGame = typeof games.$inferInsert;
type NewGamePlay = typeof gamePlays.$inferInsert;

type GameRefs = Pick<NewGame, "playlistId" | "trackId">;

/** Each call gets a fresh game number and date, so several games fit in one playlist. */
export async function makeGame(refs: GameRefs, overrides: Partial<NewGame> = {}) {
  const n = nextNumber();
  const [row] = await getTestDb()
    .insert(games)
    .values({
      gameNumber: n,
      gameDate: DateTime.fromISO("2024-01-01").plus({ days: n }).toISODate()!,
      previewUrl: "https://p.scdn.co/mp3-preview/game",
      ...refs,
      ...overrides,
    })
    .returning();
  return row;
}

export async function makeGamePlay(
  refs: Pick<NewGamePlay, "userSub" | "gameId">,
  overrides: Partial<NewGamePlay> = {},
) {
  const [row] = await getTestDb()
    .insert(gamePlays)
    .values({
      score: 3,
      hasStarted: true,
      hasFinished: true,
      guessList: [],
      ...refs,
      ...overrides,
    })
    .returning();
  return row;
}
