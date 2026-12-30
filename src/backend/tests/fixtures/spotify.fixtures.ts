import type { SpotifyPlaylist, SpotifyPlaylistItem } from "@/schemas/spotify.schemas";

type ItemOptions = {
  song?: string;
  artists?: string[];
  albumCover?: string | null;
  previewUrl?: string | null;
  isLocal?: boolean;
  type?: "track" | "episode";
};

/** A playlist item carrying only the fields the app reads. */
export function spotifyItem(spotifyId: string, options: ItemOptions = {}): SpotifyPlaylistItem {
  if (options.isLocal) return { track: { is_local: true } };
  const type = options.type ?? "track";
  const artists = options.artists ?? [type === "episode" ? null : "Artist"];
  const albumCover =
    options.albumCover === undefined ? `https://i.scdn.co/image/${spotifyId}` : options.albumCover;
  const track = {
    id: spotifyId,
    is_local: false as const,
    name: options.song ?? `Song ${spotifyId}`,
    artists: artists.map((name) => ({ name })),
    album: {
      name: type === "episode" ? "Show" : "Album",
      images: albumCover ? [{ url: albumCover }] : [],
    },
    external_urls: { spotify: `https://open.spotify.com/${type}/${spotifyId}` },
    preview_url:
      options.previewUrl === undefined
        ? `https://p.scdn.co/mp3-preview/${spotifyId}`
        : options.previewUrl,
  };
  return { track };
}

/** An item whose track Spotify no longer returns. */
export function missingTrackItem(): SpotifyPlaylistItem {
  return { track: null };
}

export function spotifyPlaylist(
  snapshotId: string,
  items: SpotifyPlaylistItem[] = [],
): SpotifyPlaylist {
  return {
    snapshot_id: snapshotId,
    tracks: { items, next: null, total: items.length },
  };
}
