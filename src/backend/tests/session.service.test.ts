import { SessionService } from "@/lib/session.service";
import { RedisService } from "@/lib/redis.service";
import { repos } from "@/db";
import config from "@/config";
import { CacheKeys } from "@/utils/redis.utils";
import type { MockRepos } from "@test/helpers/mockRepos";
import {
  MOCK_SESSION_ID,
  TEST_USER_IDENTITY,
  TEST_REFRESH_TOKEN,
  ENCRYPTED_REFRESH_TOKEN,
  sessionServiceFixtures,
} from "@test/fixtures/session.fixtures";

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("@/lib/redis.service");
jest.mock("@/utils/crypto.utils", () => ({
  encrypt: jest.fn((text: string) => `encrypted_${text}`),
  decrypt: jest.fn((text: string) => text.replace("encrypted_", "")),
  generateUUID: jest.fn(() => MOCK_SESSION_ID),
}));

const mockedRepos = repos as unknown as MockRepos;
const NOW = new Date("2026-06-01T12:00:00.000Z");

describe("SessionService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("createSession", () => {
    it.each([
      { metadata: undefined, ipAddress: null },
      { metadata: { ipAddress: "203.0.113.7" }, ipAddress: "203.0.113.7" },
    ])(
      "stores the session in the database, then caches it in Redis (ip $ipAddress)",
      async ({ metadata, ipAddress }) => {
        const result = await SessionService.createSession(
          TEST_USER_IDENTITY,
          TEST_REFRESH_TOKEN,
          metadata,
        );

        const ttlSeconds = config.session.ttlSeconds;
        expect(result).toEqual({ sessionId: MOCK_SESSION_ID, expiresIn: ttlSeconds });
        expect(mockedRepos.sessions.create).toHaveBeenCalledWith({
          sessionId: MOCK_SESSION_ID,
          userSub: TEST_USER_IDENTITY.sub,
          email: TEST_USER_IDENTITY.email,
          name: TEST_USER_IDENTITY.name,
          googleRefreshToken: ENCRYPTED_REFRESH_TOKEN,
          ipAddress,
          createdAt: NOW,
          expiresAt: new Date(NOW.getTime() + ttlSeconds * 1000),
          lastAccessed: NOW,
        });
        expect(RedisService.setJSON).toHaveBeenCalledWith(
          CacheKeys.SESSION(MOCK_SESSION_ID),
          expect.objectContaining({ sessionId: MOCK_SESSION_ID, userId: TEST_USER_IDENTITY.sub }),
          ttlSeconds,
        );
        expect(mockedRepos.sessions.create.mock.invocationCallOrder[0]).toBeLessThan(
          (RedisService.setJSON as jest.Mock).mock.invocationCallOrder[0],
        );
      },
    );

    it.each([
      { forwarded: "2001:db8::1", stored: "2001:db8::1" },
      { forwarded: "::ffff:198.51.100.4", stored: "::ffff:198.51.100.4" },
      { forwarded: "unknown", stored: null },
      { forwarded: "198.51.100.4:4711", stored: null },
      { forwarded: "fe80::1%eth0", stored: null },
    ])("stores the client address $forwarded as $stored", async ({ forwarded, stored }) => {
      await SessionService.createSession(TEST_USER_IDENTITY, TEST_REFRESH_TOKEN, {
        ipAddress: forwarded,
      });

      expect(mockedRepos.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({ ipAddress: stored }),
      );
    });
  });

  describe("getSession", () => {
    it("should return session from Redis cache if available", async () => {
      const mockSession = sessionServiceFixtures.createMockSession();
      (RedisService.getJSON as jest.Mock).mockResolvedValue(mockSession);

      const result = await SessionService.getSession(mockSession.sessionId);

      expect(result).toEqual(mockSession);
      expect(RedisService.getJSON).toHaveBeenCalledWith(CacheKeys.SESSION(mockSession.sessionId));
      expect(mockedRepos.sessions.getById).not.toHaveBeenCalled();
    });

    it.each([
      { ipAddress: null, metadata: undefined },
      { ipAddress: "203.0.113.7", metadata: { ipAddress: "203.0.113.7" } },
    ])(
      "falls back to the database, maps the row and re-caches it (ip $ipAddress)",
      async ({ ipAddress, metadata }) => {
        const row = sessionServiceFixtures.createSessionRow({
          ipAddress,
          createdAt: new Date(NOW.getTime() - 60_000),
          expiresAt: new Date(NOW.getTime() + 3_600_000),
          lastAccessed: new Date(NOW.getTime() - 30_000),
        });
        (RedisService.getJSON as jest.Mock).mockResolvedValue(null);
        mockedRepos.sessions.getById.mockResolvedValue(row);

        const result = await SessionService.getSession(MOCK_SESSION_ID);

        const expected = {
          sessionId: MOCK_SESSION_ID,
          userId: TEST_USER_IDENTITY.sub,
          email: TEST_USER_IDENTITY.email,
          name: TEST_USER_IDENTITY.name,
          googleRefreshToken: ENCRYPTED_REFRESH_TOKEN,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          lastAccessed: row.lastAccessed,
          ...(metadata && { metadata }),
        };
        expect(result).toStrictEqual(expected);
        expect(mockedRepos.sessions.getById).toHaveBeenCalledWith(MOCK_SESSION_ID);
        expect(RedisService.setJSON).toHaveBeenCalledWith(
          CacheKeys.SESSION(MOCK_SESSION_ID),
          expected,
          3600,
        );
      },
    );

    it("should return null if session not found", async () => {
      (RedisService.getJSON as jest.Mock).mockResolvedValue(null);
      mockedRepos.sessions.getById.mockResolvedValue(null);

      const result = await SessionService.getSession("non-existent-session");

      expect(result).toBeNull();
    });

    it("returns null for an expired database session without caching it", async () => {
      (RedisService.getJSON as jest.Mock).mockResolvedValue(null);
      mockedRepos.sessions.getById.mockResolvedValue(
        sessionServiceFixtures.createExpiredSessionRow(),
      );

      const result = await SessionService.getSession(MOCK_SESSION_ID);

      expect(result).toBeNull();
      expect(RedisService.setJSON).not.toHaveBeenCalled();
    });
  });

  describe("updateLastAccessed", () => {
    it("writes the new access time to Redis and the database", async () => {
      const session = sessionServiceFixtures.createMockSession({
        lastAccessed: new Date(NOW.getTime() - 60_000),
      });

      await SessionService.updateLastAccessed(session);

      expect(session.lastAccessed).toEqual(NOW);
      expect(mockedRepos.sessions.touch).toHaveBeenCalledWith(MOCK_SESSION_ID, NOW);
      expect(RedisService.setJSON).toHaveBeenCalledWith(
        CacheKeys.SESSION(MOCK_SESSION_ID),
        expect.objectContaining({ lastAccessed: NOW }),
        expect.any(Number),
      );
    });
  });

  describe("deleteSession", () => {
    it("should delete session from both Redis and the database", async () => {
      await SessionService.deleteSession(MOCK_SESSION_ID);

      expect(RedisService.delete).toHaveBeenCalledWith(CacheKeys.SESSION(MOCK_SESSION_ID));
      expect(mockedRepos.sessions.delete).toHaveBeenCalledWith(MOCK_SESSION_ID);
    });
  });

  describe("getGoogleRefreshToken", () => {
    it("should decrypt and return the refresh token", async () => {
      const mockSession = sessionServiceFixtures.createMockSession();
      (RedisService.getJSON as jest.Mock).mockResolvedValue(mockSession);

      const result = await SessionService.getGoogleRefreshToken(mockSession.sessionId);

      // decrypt mock strips "encrypted_" prefix, so we expect the original token
      expect(result).toBe(TEST_REFRESH_TOKEN);
    });

    it("should return null if session not found", async () => {
      (RedisService.getJSON as jest.Mock).mockResolvedValue(null);
      mockedRepos.sessions.getById.mockResolvedValue(null);

      const result = await SessionService.getGoogleRefreshToken("non-existent-session");

      expect(result).toBeNull();
    });
  });
});
