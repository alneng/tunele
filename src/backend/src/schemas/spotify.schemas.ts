import { z } from "zod";

// These list only the fields the app reads, so an unrelated change at Spotify can't fail a request.

export const spotifyTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number(),
});

// Items stay unknown here because most requests need only the snapshot: one unusable item must not
// fail a playlist that is already stored. `spotifyPlaylistItemsSchema` checks them where they are
// used.
export const spotifyPlaylistPageSchema = z.object({
  items: z.array(z.unknown()),
  next: z.string().nullish(),
});

export const spotifyPlaylistSchema = z.object({
  snapshot_id: z.string(),
  tracks: spotifyPlaylistPageSchema.extend({ total: z.number() }),
});

export type SpotifyPlaylist = z.infer<typeof spotifyPlaylistSchema>;

// Files from a user's own device have no Spotify ID or URL.
const localTrackSchema = z.object({ is_local: z.literal(true) });

const catalogTrackSchema = z.object({
  is_local: z.literal(false).optional(),
  id: z.string(),
  name: z.string(),
  // Null for a podcast episode, whose show is the album.
  artists: z.array(z.object({ name: z.string().nullable() })),
  album: z.object({ name: z.string(), images: z.array(z.object({ url: z.string() })) }),
  external_urls: z.object({ spotify: z.string() }),
  preview_url: z.string().nullish(),
});

const playlistItemSchema = z.object({
  // Null when Spotify no longer has the track.
  track: z.union([localTrackSchema, catalogTrackSchema]).nullable(),
});

export type SpotifyPlaylistItem = z.infer<typeof playlistItemSchema>;

export const spotifyPlaylistItemsSchema = z.array(playlistItemSchema);
