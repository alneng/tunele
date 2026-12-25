export const CacheKeys = {
  SPOTIFY_ACCESS_TOKEN: "cache:spotify_access_token",

  // Main Game
  MAIN_GAME_TRACK: (date: string) => `cache:main:game_track:${date}`,
  MAIN_TRACKLIST: "cache:main:tracklist",

  // Custom Game
  PLAYLIST_GAME_TRACK: (playlistId: string, date: string) =>
    `cache:spotify_playlist:${playlistId}:game_track:${date}`,
  PLAYLIST_TRACKLIST: (playlistId: string) => `cache:spotify_playlist:${playlistId}:tracklist`,

  // Auth
  OIDC_STATE: (state: string) => `auth:oidc:state:${state}`,
  SESSION: (sessionId: string) => `auth:session:${sessionId}`,

  // Rate limiting
  RATE_LIMIT: (limiter: string) => `ratelimit:${limiter}:`,
};

/** How long game and tracklist responses stay cached. */
export const CACHE_TTL_SECONDS = 24 * 60 * 60;
