import { randomUUID } from "node:crypto";
import { sessions, users } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { nextNumber } from "@test/factories/ids";

type NewUser = typeof users.$inferInsert;
type NewSession = typeof sessions.$inferInsert;

export async function makeUser(overrides: Partial<NewUser> = {}) {
  const n = nextNumber();
  const [row] = await getTestDb()
    .insert(users)
    .values({ googleSub: `sub-${n}`, email: `user${n}@example.com`, ...overrides })
    .returning();
  return row;
}

export async function makeSession(userSub: string, overrides: Partial<NewSession> = {}) {
  const now = new Date();
  const [row] = await getTestDb()
    .insert(sessions)
    .values({
      sessionId: randomUUID(),
      userSub,
      email: "user@example.com",
      name: "Test User",
      googleRefreshToken: "encrypted-refresh-token",
      createdAt: now,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
      lastAccessed: now,
      ...overrides,
    })
    .returning();
  return row;
}
