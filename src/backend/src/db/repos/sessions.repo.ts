import { eq, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/registry";
import { sessions } from "@/db/schema";

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

export class SessionsRepo {
  constructor(private readonly db: DbExecutor) {}

  /** `googleRefreshToken` must already be encrypted; it is stored as given. */
  async create(session: NewSession): Promise<Session> {
    const [row] = await this.db.insert(sessions).values(session).returning();
    // Sweeping at login rather than on a timer lets the serverless compute suspend when idle.
    await this.sweepExpired();
    return row;
  }

  async getById(sessionId: string): Promise<Session | null> {
    const [row] = await this.db.select().from(sessions).where(eq(sessions.sessionId, sessionId));
    return row ?? null;
  }

  async touch(sessionId: string, ts: Date): Promise<void> {
    await this.db
      .update(sessions)
      .set({ lastAccessed: ts })
      .where(eq(sessions.sessionId, sessionId));
  }

  async delete(sessionId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.sessionId, sessionId));
  }

  /** Returns the number of sessions deleted. */
  async sweepExpired(): Promise<number> {
    const result = await this.db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
    return result.rowCount ?? 0;
  }
}
