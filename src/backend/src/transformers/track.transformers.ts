import type { GameWithTrack } from "@/db/repos/games.repo";
import { GameTrack } from "@/types";

/** Picks the API fields, so a value cached by an earlier release with extra fields still returns the API shape. */
export const gameTrackTransformer = (gameTrack: GameTrack): GameTrack => {
  return {
    song: gameTrack.song,
    artists: gameTrack.artists,
    id: gameTrack.id,
    trackPreview: gameTrack.trackPreview,
    albumCover: gameTrack.albumCover,
    externalUrl: gameTrack.externalUrl,
  };
};

/** The API numbers games per playlist and plays the game's own preview, not the track's. */
export const gameWithTrackTransformer = (game: GameWithTrack): GameTrack => {
  return {
    song: game.song,
    artists: game.artists,
    id: game.gameNumber,
    trackPreview: game.previewUrl,
    albumCover: game.albumCover,
    externalUrl: game.spotifyExternalUrl,
  };
};
