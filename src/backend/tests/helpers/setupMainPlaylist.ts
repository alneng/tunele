import { playlists } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";

export async function setupMainPlaylist() {
  const [row] = await getTestDb().insert(playlists).values({ source: "main" }).returning();
  return row;
}
