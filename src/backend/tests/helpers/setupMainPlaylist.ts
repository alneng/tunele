import { playlists } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";

/** Inserts the single main playlist row; the main game resolves its ID at runtime. */
export async function setupMainPlaylist() {
  const [row] = await getTestDb().insert(playlists).values({ source: "main" }).returning();
  return row;
}
