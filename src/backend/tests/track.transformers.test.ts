import type { GameWithTrack } from "@/db/repos/games.repo";
import { gameTrackTransformer, gameWithTrackTransformer } from "@/transformers/track.transformers";
import type { GameTrack } from "@/types";

const apiFields = {
  song: "Never Gonna Give You Up",
  artists: ["Rick Astley"],
  id: 12,
  trackPreview: "https://p.scdn.co/mp3-preview/game",
  albumCover: "https://i.scdn.co/image/cover",
  externalUrl: "https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8",
};

describe("track transformers", () => {
  test("a cached game track with extra fields reads back as the six API fields", () => {
    const cached: GameTrack & Record<string, unknown> = {
      ...apiFields,
      removedField: "cached by an earlier release",
    };
    expect(gameTrackTransformer(cached)).toStrictEqual(apiFields);
  });

  test("a stored game maps to its game number and its own preview", () => {
    const game: GameWithTrack = {
      id: 999,
      gameNumber: apiFields.id,
      gameDate: "2024-01-26",
      previewUrl: apiFields.trackPreview,
      stats: [0, 0, 0, 0, 0, 0, 0],
      createdAt: new Date(),
      spotifyId: "4PTG3Z6ehGkBFwjybzWkR8",
      song: apiFields.song,
      artists: apiFields.artists,
      albumCover: apiFields.albumCover,
      spotifyExternalUrl: apiFields.externalUrl,
    };
    expect(gameWithTrackTransformer(game)).toStrictEqual(apiFields);
  });
});
