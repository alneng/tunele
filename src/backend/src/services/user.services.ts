import { repos, withTransaction } from "@/db";
import type { GamePlayInput } from "@/db/repos/gamePlays.repo";
import { savedGameDataTransformer } from "@/transformers/user-data.transformers";
import type { GameResult, SavedGameData } from "@/types/game.types";
import { HttpException } from "@/utils/errors.utils";
import Logger from "@/lib/logger";

async function assertUserExists(userId: string): Promise<void> {
  if (await repos.users.getById(userId)) return;
  Logger.error("Couldn't find user in database but session is valid", { userId });
  throw new HttpException(404, "User not found");
}

async function readSavedData(userId: string): Promise<SavedGameData> {
  return savedGameDataTransformer(await repos.gamePlays.listByUser(userId));
}

export default class UserService {
  /**
   * Get a user's saved data
   *
   * @param userId the user id (Google sub)
   * @returns the user's saved data
   */
  static async getUserData(userId: string): Promise<{ status: number; message: SavedGameData }> {
    await assertUserExists(userId);
    return { status: 200, message: await readSavedData(userId) };
  }

  /**
   * Stores the client's results and returns everything saved for the user. A stored result is
   * kept unless it is unfinished and the incoming one is finished. Results for a playlist or game
   * that doesn't exist are dropped.
   *
   * @param userId the user id (Google sub)
   * @param data the validated results to save for the user
   * @returns 201 when any result was stored, else 200, with the user's saved data
   */
  static async updateUserData(
    userId: string,
    data: SavedGameData,
  ): Promise<{ status: number; message: SavedGameData }> {
    await assertUserExists(userId);

    const { written, dropped } = await withTransaction(async (tx) => {
      // A bounded number of statements however many playlists the body names, since each one is
      // a round trip on a connection this transaction holds.
      const mainId = data.main.length > 0 ? await tx.playlists.getMainPlaylistId() : null;
      const customIds = await tx.playlists.idsBySpotifyId(Object.keys(data.custom));

      const wanted: { playlistId: number; result: GameResult }[] = [];
      let dropped = 0;
      const collect = (playlistId: number | null | undefined, results: GameResult[]) => {
        if (playlistId == null) dropped += results.length;
        else for (const result of results) wanted.push({ playlistId, result });
      };
      collect(mainId, data.main);
      for (const [spotifyPlaylistId, results] of Object.entries(data.custom)) {
        collect(customIds.get(spotifyPlaylistId), results);
      }

      const found = await tx.games.idsByNumber(
        wanted.map(({ playlistId, result }) => ({ playlistId, gameNumber: result.id })),
      );
      const gameIds = new Map(found.map((g) => [`${g.playlistId}:${g.gameNumber}`, g.id]));

      const plays: GamePlayInput[] = [];
      for (const { playlistId, result } of wanted) {
        const gameId = gameIds.get(`${playlistId}:${result.id}`);
        if (gameId === undefined) {
          dropped += 1;
          continue;
        }
        const { score, hasStarted, hasFinished, guessList } = result;
        plays.push({ gameId, score, hasStarted, hasFinished, guessList });
      }

      const written = plays.length > 0 ? await tx.gamePlays.upsertMany(userId, plays) : 0;
      return { written, dropped };
    });

    if (dropped > 0) {
      Logger.warn("Dropped synced results for unknown playlists or games", { userId, dropped });
    }

    return { status: written > 0 ? 201 : 200, message: await readSavedData(userId) };
  }
}
