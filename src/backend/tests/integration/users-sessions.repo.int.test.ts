import { randomUUID } from "node:crypto";
import { SessionsRepo } from "@/db/repos/sessions.repo";
import { UsersRepo } from "@/db/repos/users.repo";
import { sessions } from "@/db/schema";
import { dbNow, getTestDb } from "@test/helpers/pg";
import { makeSession, makeUser } from "@test/factories/users";

const MINUTE = 60 * 1000;

async function sessionIds() {
  const rows = await getTestDb().select({ id: sessions.sessionId }).from(sessions);
  return rows.map((row) => row.id).sort();
}

describe("UsersRepo", () => {
  it("upsert inserts a new user with last_login_at set", async () => {
    const repo = new UsersRepo(getTestDb());

    const before = await dbNow();
    const row = await repo.upsert({ googleSub: "sub-new", email: "new@example.com" });
    const after = await dbNow();

    expect(row).toMatchObject({ googleSub: "sub-new", email: "new@example.com" });
    expect(row.lastLoginAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(row.lastLoginAt!.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(await repo.getById("sub-new")).toEqual(row);
  });

  it("upsert on an existing user advances last_login_at and keeps the stored email", async () => {
    const repo = new UsersRepo(getTestDb());
    const existing = await makeUser({
      email: "first@example.com",
      lastLoginAt: new Date("2024-01-01T00:00:00Z"),
    });

    const before = await dbNow();
    const row = await repo.upsert({ googleSub: existing.googleSub, email: "changed@example.com" });

    expect(row.email).toBe("first@example.com");
    expect(row.lastLoginAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(await repo.getById(existing.googleSub)).toEqual(row);
  });
});

describe("SessionsRepo", () => {
  it("sweepExpired deletes only sessions whose expiry has passed", async () => {
    const user = await makeUser();
    const now = await dbNow();
    const past = new Date(now.getTime() - MINUTE);
    await makeSession(user.googleSub, { expiresAt: past });
    await makeSession(user.googleSub, { expiresAt: past });
    const live = await makeSession(user.googleSub, { expiresAt: new Date(now.getTime() + MINUTE) });

    expect(await new SessionsRepo(getTestDb()).sweepExpired()).toBe(2);
    expect(await sessionIds()).toEqual([live.sessionId]);
  });

  it("create stores the session as given and sweeps expired ones", async () => {
    const user = await makeUser();
    const now = await dbNow();
    await makeSession(user.googleSub, { expiresAt: new Date(now.getTime() - MINUTE) });
    const session = {
      sessionId: randomUUID(),
      userSub: user.googleSub,
      email: user.email,
      name: "Ada Lovelace",
      googleRefreshToken: "iv:ciphertext:tag",
      ipAddress: "203.0.113.7",
      createdAt: now,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * MINUTE),
      lastAccessed: now,
    };

    const row = await new SessionsRepo(getTestDb()).create(session);

    expect(row).toEqual(session);
    expect(await sessionIds()).toEqual([session.sessionId]);
  });

  it("touch and delete change only the named session", async () => {
    const repo = new SessionsRepo(getTestDb());
    const user = await makeUser();
    const target = await makeSession(user.googleSub);
    const other = await makeSession(user.googleSub);
    const ts = new Date(target.lastAccessed.getTime() + MINUTE);

    await repo.touch(target.sessionId, ts);
    expect((await repo.getById(target.sessionId))?.lastAccessed).toEqual(ts);
    expect(await repo.getById(other.sessionId)).toEqual(other);

    await repo.delete(target.sessionId);
    expect(await repo.getById(target.sessionId)).toBeNull();
    expect(await repo.getById(other.sessionId)).toEqual(other);
  });
});

describe("getById", () => {
  it.each([
    { repo: "UsersRepo", lookup: () => new UsersRepo(getTestDb()).getById("no-such-user") },
    { repo: "SessionsRepo", lookup: () => new SessionsRepo(getTestDb()).getById(randomUUID()) },
  ])("$repo returns null for an unknown ID", async ({ lookup }) => {
    // Seed a row so a lookup that ignored its ID would return it instead of null.
    await makeSession((await makeUser()).googleSub);

    expect(await lookup()).toBeNull();
  });
});

describe("SessionsRepo with a malformed session ID", () => {
  it("finds nothing and changes nothing, instead of failing the uuid cast", async () => {
    const user = await makeUser();
    const session = await makeSession(user.googleSub);
    const repo = new SessionsRepo(getTestDb());

    await expect(repo.getById("not-a-uuid")).resolves.toBeNull();
    await expect(repo.touch("not-a-uuid", new Date())).resolves.toBeUndefined();
    await expect(repo.delete("not-a-uuid")).resolves.toBeUndefined();
    expect(await sessionIds()).toEqual([session.sessionId]);
  });
});
