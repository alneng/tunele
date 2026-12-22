import { eq, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/registry";
import { sessions } from "@/db/schema";

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

// Session IDs arrive from cookies; a malformed one would fail the uuid cast with a server error
// instead of simply matching nothing.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SessionsRepo {
  constructor(private readonly db: DbExecutor) {}

  /** `googleRefreshToken` must already be encrypted; it is stored as given. */
  create(session: NewSession): Promise<Session> {
    // One transaction, so a failed sweep never leaves a stored session behind a failed login.
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(sessions).values(session).returning();
      // Sweeping at login rather than on a timer lets the serverless compute suspend when idle.
      await new SessionsRepo(tx).sweepExpired();
      return row;
    });
  }

  async getById(sessionId: string): Promise<Session | null> {
    if (!UUID.test(sessionId)) return null;
    const [row] = await this.db.select().from(sessions).where(eq(sessions.sessionId, sessionId));
    return row ?? null;
  }

  async touch(sessionId: string, ts: Date): Promise<void> {
    if (!UUID.test(sessionId)) return;
    await this.db
      .update(sessions)
      .set({ lastAccessed: ts })
      .where(eq(sessions.sessionId, sessionId));
  }

  async delete(sessionId: string): Promise<void> {
    if (!UUID.test(sessionId)) return;
    await this.db.delete(sessions).where(eq(sessions.sessionId, sessionId));
  }

  /** Returns the number of sessions deleted. */
  async sweepExpired(): Promise<number> {
    const result = await this.db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
    return result.rowCount ?? 0;
  }
}
