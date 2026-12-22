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
      const plays: GamePlayInput[] = [];
      let dropped = 0;

      const collect = async (playlistId: number | null, results: GameResult[]) => {
        if (playlistId === null) {
          dropped += results.length;
          return;
        }
        const gameIds = await tx.games.idsByNumber(
          playlistId,
          results.map((result) => result.id),
        );
        for (const { id, score, hasStarted, hasFinished, guessList } of results) {
          const gameId = gameIds.get(id);
          if (gameId === undefined) dropped += 1;
          else plays.push({ gameId, score, hasStarted, hasFinished, guessList });
        }
      };

      if (data.main.length > 0) await collect(await tx.playlists.getMainPlaylistId(), data.main);
      for (const [spotifyPlaylistId, results] of Object.entries(data.custom)) {
        if (results.length === 0) continue;
        const playlist = await tx.playlists.getBySpotifyId(spotifyPlaylistId);
        await collect(playlist?.id ?? null, results);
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
