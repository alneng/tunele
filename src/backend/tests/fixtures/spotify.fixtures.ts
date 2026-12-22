import type { PlaylistTrackObject, SpotifyPlaylistObject, TrackObject } from "@/types";

type ItemOptions = {
  song?: string;
  artists?: string[];
  albumCover?: string | null;
  previewUrl?: string | null;
  isLocal?: boolean;
  type?: "track" | "episode";
};

/** A playlist item carrying only the fields the app reads. */
export function spotifyItem(spotifyId: string, options: ItemOptions = {}): PlaylistTrackObject {
  const type = options.type ?? "track";
  const albumCover =
    options.albumCover === undefined ? `https://i.scdn.co/image/${spotifyId}` : options.albumCover;
  const track = {
    id: spotifyId,
    type,
    is_local: options.isLocal ?? false,
    name: options.song ?? `Song ${spotifyId}`,
    artists: (options.artists ?? ["Artist"]).map((name) => ({ name })),
    album: { images: albumCover ? [{ url: albumCover, height: 640, width: 640 }] : [] },
    external_urls: { spotify: `https://open.spotify.com/${type}/${spotifyId}` },
    preview_url:
      options.previewUrl === undefined
        ? `https://p.scdn.co/mp3-preview/${spotifyId}`
        : options.previewUrl,
  } as unknown as TrackObject;
  return { is_local: track.is_local, track } as PlaylistTrackObject;
}

/** An item whose track Spotify no longer returns. */
export function missingTrackItem(): PlaylistTrackObject {
  return { is_local: false, track: null } as unknown as PlaylistTrackObject;
}

export function spotifyPlaylist(
  snapshotId: string,
  items: PlaylistTrackObject[] = [],
): SpotifyPlaylistObject {
  return {
    snapshot_id: snapshotId,
    tracks: { items, next: null, total: items.length },
  } as unknown as SpotifyPlaylistObject;
}
