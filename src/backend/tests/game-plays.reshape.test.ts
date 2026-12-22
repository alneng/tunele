import { toSavedGameData, type UserGamePlay } from "@/db/repos/gamePlays.repo";
import type { TrackGuess } from "@/types/game.types";

const guess: TrackGuess = {
  answer: { song: "Song", artists: ["Artist"], formattedString: "Song - Artist" },
  isCorrect: true,
  isSkipped: false,
  isArtist: false,
};

function row(overrides: Partial<UserGamePlay>): UserGamePlay {
  return {
    gameNumber: 1,
    source: "main",
    spotifyPlaylistId: null,
    score: 1,
    hasStarted: true,
    hasFinished: true,
    guessList: [guess],
    ...overrides,
  };
}

const custom = (spotifyPlaylistId: string, gameNumber: number) =>
  row({ source: "spotify", spotifyPlaylistId, gameNumber });

describe("toSavedGameData", () => {
  it("groups rows into main and per-playlist custom arrays, sorted by game number", () => {
    const rows = [
      custom("playlistB", 7),
      row({ gameNumber: 12, score: 4, hasFinished: false, guessList: [] }),
      custom("playlistA", 3),
      row({ gameNumber: 2 }),
      custom("playlistA", 1),
    ];

    expect(toSavedGameData(rows)).toStrictEqual({
      main: [
        { id: 2, score: 1, hasStarted: true, hasFinished: true, guessList: [guess] },
        { id: 12, score: 4, hasStarted: true, hasFinished: false, guessList: [] },
      ],
      custom: {
        playlistA: [
          { id: 1, score: 1, hasStarted: true, hasFinished: true, guessList: [guess] },
          { id: 3, score: 1, hasStarted: true, hasFinished: true, guessList: [guess] },
        ],
        playlistB: [{ id: 7, score: 1, hasStarted: true, hasFinished: true, guessList: [guess] }],
      },
    });
  });

  it("gives empty main and custom for no rows", () => {
    expect(toSavedGameData([])).toStrictEqual({ main: [], custom: {} });
  });
});
