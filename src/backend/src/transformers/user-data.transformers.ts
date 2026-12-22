import type { UserGamePlay } from "@/db/repos/gamePlays.repo";
import type { GameResult, SavedGameData } from "@/types/game.types";

/** Groups a user's plays into the saved-data shape: main results, then results per playlist. */
export const savedGameDataTransformer = (plays: UserGamePlay[]): SavedGameData => {
  const data: SavedGameData = { main: [], custom: {} };
  for (const play of plays) {
    const result: GameResult = {
      id: play.gameNumber,
      score: play.score,
      hasStarted: play.hasStarted,
      hasFinished: play.hasFinished,
      guessList: play.guessList,
    };
    if (play.source === "main") {
      data.main.push(result);
    } else {
      // playlists_source_check guarantees a Spotify playlist has an ID.
      (data.custom[play.spotifyPlaylistId!] ??= []).push(result);
    }
  }
  const byId = (a: GameResult, b: GameResult) => a.id - b.id;
  data.main.sort(byId);
  for (const results of Object.values(data.custom)) results.sort(byId);
  return data;
};
