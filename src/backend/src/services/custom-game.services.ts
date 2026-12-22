import { repos } from "@/db";
import Logger from "@/lib/logger";
import { RedisService } from "@/lib/redis.service";
import { gameTrackTransformer, gameWithTrackTransformer } from "@/transformers/track.transformers";
import { GameTrack, Track } from "@/types";
import { refreshPlaylist } from "@/utils/custom-game.utils";
import { HttpException } from "@/utils/errors.utils";
import { chooseNewGameTrack } from "@/utils/game-selection.utils";
import { CacheKeys } from "@/utils/redis.utils";
import { fetchPlaylist } from "@/utils/spotify.utils";

const CACHE_TTL_SECONDS = 24 * 60 * 60;

export default class CustomGameService {
  /**
   * Gets the playlist's game for `localDate` ("yyyy-MM-dd"), creating it if needed. The playlist is
   * stored or refreshed from Spotify first when it is unknown, its snapshot changed, or
   * `refreshFlag` is set.
   */
  static async getDailySong(
    spotifyPlaylistId: string,
    localDate: string,
    refreshFlag: boolean,
  ): Promise<GameTrack> {
    const cacheKey = CacheKeys.PLAYLIST_GAME_TRACK(spotifyPlaylistId, localDate);
    const cached = await RedisService.getJSON<GameTrack>(cacheKey);
    if (cached) return gameTrackTransformer(cached);

    const spotifyPlaylist = await fetchPlaylist(spotifyPlaylistId);
    let playlist = await repos.playlists.getBySpotifyId(spotifyPlaylistId);
    if (!playlist || refreshFlag || spotifyPlaylist.snapshot_id !== playlist.spotifySnapshotId) {
      playlist = await refreshPlaylist(spotifyPlaylistId, playlist);
    }

    const game =
      (await repos.games.getByDate(playlist.id, localDate)) ??
      (await chooseNewGameTrack(playlist.id, localDate));
    const gameTrack = gameWithTrackTransformer(game);

    await RedisService.setJSON(cacheKey, gameTrack, CACHE_TTL_SECONDS);
    return gameTrack;
  }

  /** The playlist's tracks in playlist order, or none when the playlist has never been played. */
  static async getAllSongs(spotifyPlaylistId: string): Promise<Track[]> {
    const cacheKey = CacheKeys.PLAYLIST_TRACKLIST(spotifyPlaylistId);
    const cached = await RedisService.getJSON<Track[]>(cacheKey);
    if (cached) return cached;

    const playlist = await repos.playlists.getBySpotifyId(spotifyPlaylistId);
    if (!playlist) return [];

    const tracklist = await repos.playlists.listTracks(playlist.id);
    await RedisService.setJSON(cacheKey, tracklist, CACHE_TTL_SECONDS);
    return tracklist;
  }

  /**
   * Counts one finish with `score` (an integer from 0 to 6) for the playlist's game on `localDate`.
   *
   * @throws HttpException 400 when the playlist or its game for the date doesn't exist
   */
  static async postStats(spotifyPlaylistId: string, localDate: string, score: number) {
    const playlist = await repos.playlists.getBySpotifyId(spotifyPlaylistId);
    const counted =
      playlist !== null && (await repos.games.incrementStats(playlist.id, localDate, score));
    if (!counted) {
      Logger.error("Failed to post stats", {
        spotifyPlaylistId,
        playlistId: playlist?.id,
        localDate,
        score,
      });
      throw new HttpException(400, "Failed to post stats");
    }
    return { success: true };
  }
}
