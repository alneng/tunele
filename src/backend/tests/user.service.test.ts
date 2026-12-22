jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());

import { repos, withTransaction } from "@/db";
import type { UserGamePlay } from "@/db/repos/gamePlays.repo";
import type { Playlist } from "@/db/repos/playlists.repo";
import type { User } from "@/db/repos/users.repo";
import Logger from "@/lib/logger";
import UserService from "@/services/user.services";
import type { GameResult, SavedGameData } from "@/types/game.types";
import { sampleGuess as guess } from "@test/fixtures/game.fixtures";
import type { MockRepos } from "@test/helpers/mockRepos";

const mocked = repos as unknown as MockRepos;

const USER_ID = "123456789012345678901";
const MAIN_PLAYLIST_ID = 1;
const KNOWN_KEY = "knownPlaylist000000000";
const UNKNOWN_KEY = "unknownPlaylist0000000";

const user = { googleSub: USER_ID, email: "user@example.com" } as User;
const knownPlaylist = { id: 2, source: "spotify", spotifyPlaylistId: KNOWN_KEY } as Playlist;

function result(id: number, overrides: Partial<GameResult> = {}): GameResult {
  return { id, score: 2, hasStarted: true, hasFinished: true, guessList: [guess], ...overrides };
}

function play(gameId: number, from: GameResult) {
  const { score, hasStarted, hasFinished, guessList } = from;
  return { gameId, score, hasStarted, hasFinished, guessList };
}

const storedRows: UserGamePlay[] = [
  {
    gameNumber: 3,
    source: "main",
    spotifyPlaylistId: null,
    score: 0,
    hasStarted: true,
    hasFinished: false,
    guessList: [guess],
  },
  {
    gameNumber: 5,
    source: "spotify",
    spotifyPlaylistId: KNOWN_KEY,
    score: 4,
    hasStarted: true,
    hasFinished: true,
    guessList: [],
  },
];
const storedData: SavedGameData = {
  main: [{ id: 3, score: 0, hasStarted: true, hasFinished: false, guessList: [guess] }],
  custom: {
    [KNOWN_KEY]: [{ id: 5, score: 4, hasStarted: true, hasFinished: true, guessList: [] }],
  },
};

describe("UserService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.users.getById.mockResolvedValue(user);
    mocked.gamePlays.listByUser.mockResolvedValue([]);
    mocked.gamePlays.upsertMany.mockResolvedValue(0);
    mocked.playlists.getMainPlaylistId.mockResolvedValue(MAIN_PLAYLIST_ID);
    mocked.playlists.idsBySpotifyId.mockImplementation(
      async (ids) =>
        new Map(ids.filter((id) => id === KNOWN_KEY).map((id) => [id, knownPlaylist.id])),
    );
    mocked.games.idsByNumber.mockResolvedValue([]);
  });

  it.each([
    { method: "getUserData", call: () => UserService.getUserData(USER_ID) },
    {
      method: "updateUserData",
      call: () => UserService.updateUserData(USER_ID, { main: [result(1)], custom: {} }),
    },
  ])("$method responds 404 for an unknown user without touching game data", async ({ call }) => {
    mocked.users.getById.mockResolvedValue(null);

    await expect(call()).rejects.toMatchObject({ status: 404, message: "User not found" });
    expect(mocked.users.getById).toHaveBeenCalledWith(USER_ID);
    expect(withTransaction).not.toHaveBeenCalled();
    expect(mocked.gamePlays.listByUser).not.toHaveBeenCalled();
    expect(mocked.gamePlays.upsertMany).not.toHaveBeenCalled();
  });

  describe("getUserData", () => {
    it("returns empty data for a user with no plays and writes nothing", async () => {
      await expect(UserService.getUserData(USER_ID)).resolves.toStrictEqual({
        status: 200,
        message: { main: [], custom: {} },
      });
      expect(withTransaction).not.toHaveBeenCalled();
      expect(mocked.gamePlays.upsertMany).not.toHaveBeenCalled();
    });

    it("groups the user's stored plays into main and custom results", async () => {
      mocked.gamePlays.listByUser.mockResolvedValue(storedRows);

      await expect(UserService.getUserData(USER_ID)).resolves.toStrictEqual({
        status: 200,
        message: storedData,
      });
      expect(mocked.gamePlays.listByUser).toHaveBeenCalledWith(USER_ID);
    });
  });

  describe("updateUserData", () => {
    it("writes only results whose playlist and game exist, with game IDs from the database", async () => {
      const mainKnown = result(1, { score: 0, hasFinished: false });
      const mainUnknownGame = result(2);
      // Game 5 exists only in the custom playlist, so the main result with that number is unknown.
      const mainNumberOfOtherPlaylist = result(5);
      const customKnown = result(5, { score: 6 });
      // Fields the client has no say over must not reach the write.
      const tampered = { ...customKnown, gameId: 999, userSub: "someone-else" } as GameResult;
      const body: SavedGameData = {
        main: [mainKnown, mainUnknownGame, mainNumberOfOtherPlaylist],
        custom: { [KNOWN_KEY]: [tampered], [UNKNOWN_KEY]: [result(7), result(8)] },
      };
      const storedGames = [
        { playlistId: MAIN_PLAYLIST_ID, gameNumber: 1, id: 101 },
        { playlistId: knownPlaylist.id, gameNumber: 5, id: 205 },
      ];
      mocked.games.idsByNumber.mockImplementation(async (refs) =>
        storedGames.filter((game) =>
          refs.some(
            (ref) => ref.playlistId === game.playlistId && ref.gameNumber === game.gameNumber,
          ),
        ),
      );
      mocked.gamePlays.upsertMany.mockResolvedValue(2);
      const warn = jest.spyOn(Logger, "warn").mockImplementation(() => undefined);

      await UserService.updateUserData(USER_ID, body);

      expect(mocked.playlists.idsBySpotifyId.mock.calls).toEqual([[[KNOWN_KEY, UNKNOWN_KEY]]]);
      expect(mocked.games.idsByNumber.mock.calls).toEqual([
        [
          [
            { playlistId: MAIN_PLAYLIST_ID, gameNumber: 1 },
            { playlistId: MAIN_PLAYLIST_ID, gameNumber: 2 },
            { playlistId: MAIN_PLAYLIST_ID, gameNumber: 5 },
            { playlistId: knownPlaylist.id, gameNumber: 5 },
          ],
        ],
      ]);
      expect(mocked.gamePlays.upsertMany.mock.calls).toStrictEqual([
        [USER_ID, [play(101, mainKnown), play(205, customKnown)]],
      ]);
      expect(warn).toHaveBeenCalledWith(expect.any(String), { userId: USER_ID, dropped: 4 });
    });

    it.each([
      { written: 2, status: 201 },
      { written: 0, status: 200 },
    ])(
      "responds $status when $written rows are written, with the data read back afterwards",
      async ({ written, status }) => {
        mocked.games.idsByNumber.mockResolvedValue([
          { playlistId: MAIN_PLAYLIST_ID, gameNumber: 3, id: 103 },
        ]);
        mocked.gamePlays.upsertMany.mockResolvedValue(written);
        mocked.gamePlays.listByUser.mockResolvedValue(storedRows);

        await expect(
          UserService.updateUserData(USER_ID, { main: [result(3)], custom: {} }),
        ).resolves.toStrictEqual({ status, message: storedData });

        const [upsertOrder] = mocked.gamePlays.upsertMany.mock.invocationCallOrder;
        const [listOrder] = mocked.gamePlays.listByUser.mock.invocationCallOrder;
        expect(listOrder).toBeGreaterThan(upsertOrder);
      },
    );

    it.each<SavedGameData & { case: string; mainPlaylistId: number | null }>([
      { case: "an empty body", mainPlaylistId: MAIN_PLAYLIST_ID, main: [], custom: {} },
      {
        case: "no main playlist and an unknown custom playlist",
        mainPlaylistId: null,
        main: [result(1)],
        custom: { [UNKNOWN_KEY]: [result(2)] },
      },
      {
        case: "unknown game numbers",
        mainPlaylistId: MAIN_PLAYLIST_ID,
        main: [result(1)],
        custom: { [KNOWN_KEY]: [result(2)] },
      },
    ])("skips the write and responds 200 for $case", async ({ mainPlaylistId, main, custom }) => {
      mocked.playlists.getMainPlaylistId.mockResolvedValue(mainPlaylistId);

      await expect(UserService.updateUserData(USER_ID, { main, custom })).resolves.toStrictEqual({
        status: 200,
        message: { main: [], custom: {} },
      });
      expect(mocked.gamePlays.upsertMany).not.toHaveBeenCalled();
    });
  });
});
