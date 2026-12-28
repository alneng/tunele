import axios from "axios";
import qs from "qs";
import {
  HttpException,
  IncompletePlaylistException,
  PlaylistNotFoundException,
} from "@/utils/errors.utils";
import {
  spotifyPlaylistPageSchema,
  spotifyPlaylistSchema,
  spotifyTokenResponseSchema,
  type SpotifyPlaylist,
} from "@/schemas/spotify.schemas";
import config from "@/config";
import Logger from "@/lib/logger";
import { RedisService } from "@/lib/redis.service";
import { CacheKeys } from "@/utils/redis.utils";
import { spotifyMetrics } from "@/metrics/spotify.metrics";
import { startTimer } from "@/metrics/registry";

/**
 * Produces a Spotify access token
 *
 * @returns a Spotify access token
 */
async function fetchAccessToken(): Promise<string> {
  const end = startTimer();
  try {
    const token = await RedisService.getString(CacheKeys.SPOTIFY_ACCESS_TOKEN);
    if (token) return token;

    const options = {
      method: "POST",
      headers: {
        Authorization: `Basic ${config.spotify.clientKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      data: qs.stringify({ grant_type: "client_credentials" }),
      url: "https://accounts.spotify.com/api/token",
    };
    const response = await axios(options);
    const { access_token, expires_in } = spotifyTokenResponseSchema.parse(response.data);

    spotifyMetrics.recordRequest("token", "success", end());

    // Cache the access token for the duration of its validity minus a buffer of 60 seconds
    await RedisService.setString(CacheKeys.SPOTIFY_ACCESS_TOKEN, access_token, expires_in - 60);

    return access_token;
  } catch (error) {
    spotifyMetrics.recordRequest("token", "error", end());

    Logger.error("Failed to fetch access token", {
      error,
      method: fetchAccessToken.name,
    });
    throw new HttpException(500, "Failed to fetch server access token");
  }
}

/**
 * Fetches a Spotify playlist.
 *
 * @param playlistId the id of the playlist
 * @param options options for fetching the playlist
 * @param options.fetchAllTracks whether to fetch all tracks in the playlist
 * @returns the playlist, with its items unchecked
 * @throws IncompletePlaylistException if all tracks were asked for and some are missing
 */
export async function fetchPlaylist(
  playlistId: string,
  options: { fetchAllTracks: boolean } = { fetchAllTracks: false },
): Promise<SpotifyPlaylist> {
  const token = await fetchAccessToken();
  const end = startTimer();
  let playlist: SpotifyPlaylist;
  try {
    const response = await axios({
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      url: `https://api.spotify.com/v1/playlists/${playlistId}`,
    });

    playlist = spotifyPlaylistSchema.parse(response.data);
    spotifyMetrics.recordRequest("playlist", "success", end());
  } catch (error) {
    spotifyMetrics.recordRequest("playlist", "error", end());

    if (axios.isAxiosError(error) && error.response?.data) {
      const errorData = error.response.data;
      if (errorData.error?.status === 404) throw new PlaylistNotFoundException();
    }

    Logger.error("Failed to fetch playlist", {
      error,
      method: fetchPlaylist.name,
      data: { playlistId },
    });
    throw new HttpException(500, "Failed to fetch playlist");
  }

  if (options.fetchAllTracks) {
    const { tracks } = playlist;
    if (tracks.next) tracks.items = tracks.items.concat(await fetchTracks(tracks.next, token));
    // Spotify's total includes removed tracks and local files, and so do the items.
    if (tracks.items.length < tracks.total) {
      throw new IncompletePlaylistException(tracks.items.length, tracks.total);
    }
  }
  return playlist;
}

/**
 * Fetches some of the songs in a Spotify playlist
 *
 * @param nextUrl the url of the next block of Spotify songs
 * @param token a Spotify access token
 * @returns the songs from that block on, stopping at the first block that fails
 */
async function fetchTracks(nextUrl: string, token: string): Promise<unknown[]> {
  const end = startTimer();
  try {
    const response = await axios({
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      url: nextUrl,
    });

    const { items, next } = spotifyPlaylistPageSchema.parse(response.data);
    spotifyMetrics.recordRequest("tracks", "success", end());

    return next ? items.concat(await fetchTracks(next, token)) : items;
  } catch (error) {
    spotifyMetrics.recordRequest("tracks", "error", end());

    Logger.error("Failed to fetch tracks", {
      error,
      method: fetchTracks.name,
      data: { nextUrl },
    });
    return [];
  }
}
