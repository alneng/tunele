import { repos } from "@/db";

/**
 * Marks every track in the main game as unplayed. Does nothing when there is no main playlist.
 */
export const resetAllMainGameTracks = async () => {
  const mainId = await repos.playlists.getMainPlaylistId();
  if (mainId === null) return;
  await repos.playlists.recordReset(mainId, null);
};
