import UserService from "@/services/user.services";
import type { SavedGameData, TrackGuess } from "@/types/game.types";
import { setupMainPlaylist } from "@test/helpers/setupMainPlaylist";
import { makeGame } from "@test/factories/games";
import { spotifyLikeId } from "@test/factories/ids";
import { makePlaylist } from "@test/factories/playlists";
import { makeTrack } from "@test/factories/tracks";
import { makeUser } from "@test/factories/users";

const skip: TrackGuess = {
  answer: { formattedString: "", song: "", artists: [] },
  isCorrect: false,
  isSkipped: true,
  isArtist: false,
};

function guess(song: string, artists: string[], flags: Partial<TrackGuess> = {}): TrackGuess {
  return {
    answer: { formattedString: `${song} - ${artists.join(", ")}`, song, artists },
    isCorrect: false,
    isSkipped: false,
    isArtist: false,
    ...flags,
  };
}

async function gameNumbers(playlistId: number, count: number) {
  const trackId = (await makeTrack()).id;
  const numbers: number[] = [];
  for (let i = 0; i < count; i++)
    numbers.push((await makeGame({ playlistId, trackId })).gameNumber);
  return numbers;
}

describe("UserService", () => {
  it("round-trips synced results, dropping ones for unknown games", async () => {
    const { googleSub: userId } = await makeUser();
    const [main1, main2] = await gameNumbers((await setupMainPlaylist()).id, 2);
    const playlistA = await makePlaylist();
    const playlistB = await makePlaylist();
    const [a1, a2] = await gameNumbers(playlistA.id, 2);
    const [b1] = await gameNumbers(playlistB.id, 1);

    const saved: SavedGameData = {
      main: [
        {
          id: main1,
          score: 3,
          hasStarted: true,
          hasFinished: true,
          guessList: [
            skip,
            guess("Wrong Song", ["Right Artist"], { isArtist: true }),
            guess("Right Song", ["Right Artist", "Feature"], { isCorrect: true, isArtist: true }),
          ],
        },
        {
          id: main2,
          score: 0,
          hasStarted: true,
          hasFinished: false,
          guessList: [skip, guess("Other Song", ["Other Artist"])],
        },
      ],
      custom: {
        [playlistA.spotifyPlaylistId!]: [
          {
            id: a1,
            score: 0,
            hasStarted: true,
            hasFinished: true,
            guessList: [skip, skip, skip, skip, skip, guess("Last Try", ["Someone"])],
          },
          {
            id: a2,
            score: 1,
            hasStarted: true,
            hasFinished: true,
            guessList: [guess("First Try", ["Band"], { isCorrect: true, isArtist: true })],
          },
        ],
        [playlistB.spotifyPlaylistId!]: [
          { id: b1, score: 0, hasStarted: true, hasFinished: false, guessList: [skip] },
        ],
      },
    };
    const unknownGame = { ...saved.main[0], id: Math.max(main1, main2, a1, a2, b1) + 1000 };
    const body: SavedGameData = {
      main: [...saved.main, unknownGame],
      custom: { ...saved.custom, [spotifyLikeId("unknown")]: [saved.main[0]] },
    };

    await expect(UserService.updateUserData(userId, body)).resolves.toEqual({
      status: 201,
      message: saved,
    });
    await expect(UserService.getUserData(userId)).resolves.toEqual({ status: 200, message: saved });
    await expect(UserService.updateUserData(userId, body)).resolves.toEqual({
      status: 200,
      message: saved,
    });
  });
});
