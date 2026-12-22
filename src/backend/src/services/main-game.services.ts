import { repos } from "@/db";
import { HttpException } from "@/utils/errors.utils";
import { gameTrackTransformer, gameWithTrackTransformer } from "@/transformers/track.transformers";
import { GameTrack, Track } from "@/types";
import { chooseNewGameTrack } from "@/utils/game-selection.utils";
import Logger from "@/lib/logger";
import { RedisService } from "@/lib/redis.service";
import { CacheKeys } from "@/utils/redis.utils";

const CACHE_TTL_SECONDS = 24 * 60 * 60;

export default class MainGameService {
  /**
   * Gets the main game for a date, creating it on first request.
   *
   * @param localDate the player's local date, "yyyy-MM-dd"
   * @returns the game's track
   */
  static async getDailySong(localDate: string): Promise<GameTrack> {
    const cached = await RedisService.getJSON<GameTrack>(CacheKeys.MAIN_GAME_TRACK(localDate));
    if (cached) return gameTrackTransformer(cached);

    const mainId = await repos.playlists.getMainPlaylistId();
    if (mainId === null) {
      Logger.info("Could not find a game snapshot", {
        detail: "No main playlist. Has the database been seeded?",
        method: MainGameService.getDailySong.name,
        data: { localDate },
      });
      throw new HttpException(404, "Could not find a game snapshot");
    }

    const game =
      (await repos.games.getByDate(mainId, localDate)) ??
      (await chooseNewGameTrack(mainId, localDate));
    const gameTrack = gameWithTrackTransformer(game);

    await RedisService.setJSON<GameTrack>(
      CacheKeys.MAIN_GAME_TRACK(localDate),
      gameTrack,
      CACHE_TTL_SECONDS,
    );
    return gameTrack;
  }

  /**
   * Gets every song in the main playlist, in playlist order.
   *
   * @returns List of song objects {song: String, artists: String[]}
   */
  static async getAllSongs(): Promise<Track[]> {
    const cached = await RedisService.getJSON<Track[]>(CacheKeys.MAIN_TRACKLIST);
    if (cached) return cached;

    const mainId = await repos.playlists.getMainPlaylistId();
    if (mainId === null) {
      Logger.info("Could not find a game snapshot", {
        detail: "No main playlist. Has the database been seeded?",
        method: MainGameService.getAllSongs.name,
      });
      return [];
    }

    const tracklist = await repos.playlists.listTracks(mainId);
    await RedisService.setJSON<Track[]>(CacheKeys.MAIN_TRACKLIST, tracklist, CACHE_TTL_SECONDS);
    return tracklist;
  }

  /**
   * Counts one finished main game.
   *
   * @param localDate the player's local date, "yyyy-MM-dd"
   * @param score the player's score, an integer from 0 to 6
   * @throws HttpException if there is no main game on that date
   * @returns status of post
   */
  static async postStats(localDate: string, score: number) {
    const mainId = await repos.playlists.getMainPlaylistId();
    const counted = mainId !== null && (await repos.games.incrementStats(mainId, localDate, score));
    if (!counted) {
      Logger.error("Failed to post stats", {
        method: MainGameService.postStats.name,
        data: { localDate, score },
      });
      throw new HttpException(400, "Failed to post stats");
    }
    return { success: true };
  }
}
