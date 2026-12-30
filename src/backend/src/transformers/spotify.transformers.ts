import type { TrackInput } from "@/db/repos/tracks.repo";
import { spotifyPlaylistItemsSchema } from "@/schemas/spotify.schemas";

const ALBUM_PLACEHOLDER = "/album-placeholder.svg";

// Postgres text columns reject NUL, and Spotify passes user-written metadata through verbatim.
const stripNul = (value: string) => value.replaceAll("\u0000", "");

/**
 * The playable items in playlist order; podcast episodes come back in track form and are kept.
 *
 * @throws ZodError if an item is not in the form Spotify documents
 */
export function spotifyTrackInputs(items: unknown[]): TrackInput[] {
  const inputs: TrackInput[] = [];
  for (const { track } of spotifyPlaylistItemsSchema.parse(items)) {
    if (!track || track.is_local) continue;
    const albumCover = track.album.images[0]?.url;
    inputs.push({
      spotifyId: stripNul(track.id),
      spotifyExternalUrl: stripNul(track.external_urls.spotify),
      song: stripNul(track.name),
      // An episode is credited to its show: players can only find songs that have an artist.
      artists: track.artists.map((artist) => stripNul(artist.name ?? track.album.name)),
      albumCover: albumCover ? stripNul(albumCover) : ALBUM_PLACEHOLDER,
      previewUrl: track.preview_url ? stripNul(track.preview_url) : null,
    });
  }
  return inputs;
}
