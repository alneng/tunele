import { eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/registry";
import { users } from "@/db/schema";

export type User = typeof users.$inferSelect;

export class UsersRepo {
  constructor(private readonly db: DbExecutor) {}

  /** Records a login. A returning user keeps the email stored at first sign-in. */
  async upsert({ googleSub, email }: { googleSub: string; email: string }): Promise<User> {
    const [row] = await this.db
      .insert(users)
      .values({ googleSub, email, lastLoginAt: sql`now()` })
      .onConflictDoUpdate({ target: users.googleSub, set: { lastLoginAt: sql`now()` } })
      .returning();
    return row;
  }

  async getById(googleSub: string): Promise<User | null> {
    const [row] = await this.db.select().from(users).where(eq(users.googleSub, googleSub));
    return row ?? null;
  }
}
