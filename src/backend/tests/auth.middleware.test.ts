import { Request, Response, NextFunction } from "express";
import { requireAuth } from "@/middleware/auth.middleware";
import { SessionService } from "@/lib/session.service";
import Logger from "@/lib/logger";
import { createExpiredSession, createMockSession } from "@test/fixtures/session.fixtures";
import { makeDrizzleError } from "@test/fixtures/errors.fixtures";

jest.mock("@/lib/session.service");
jest.mock("@/lib/logger");

describe("Auth Middleware", () => {
  let mockRequest: Partial<Request>;
  let mockResponse: Partial<Response>;
  let mockNext: NextFunction;

  beforeEach(() => {
    mockRequest = { cookies: {} };
    mockResponse = {};
    mockNext = jest.fn();
    jest.clearAllMocks();
  });

  describe("requireAuth", () => {
    it("should attach session to request if valid", async () => {
      const mockSession = createMockSession();
      mockRequest.cookies = { session: mockSession.sessionId };
      (SessionService.getSession as jest.Mock).mockResolvedValue(mockSession);
      (SessionService.updateLastAccessed as jest.Mock).mockResolvedValue(undefined);

      await requireAuth(mockRequest as Request, mockResponse as Response, mockNext);

      expect(mockRequest.session).toEqual(mockSession);
      expect(mockRequest.userId).toBe(mockSession.userId);
      expect(mockNext).toHaveBeenCalledWith();
      expect(mockNext).not.toHaveBeenCalledWith(expect.any(Error));
    });

    it("should throw AccessDeniedException if no session cookie", async () => {
      await requireAuth(mockRequest as Request, mockResponse as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(
        expect.objectContaining({ status: 401, message: "No session provided" }),
      );
    });

    it("should throw AccessDeniedException if session not found", async () => {
      const mockSession = createMockSession();
      mockRequest.cookies = { session: mockSession.sessionId };
      (SessionService.getSession as jest.Mock).mockResolvedValue(null);

      await requireAuth(mockRequest as Request, mockResponse as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 401,
          message: "Invalid session",
        }),
      );
    });

    it("should throw AccessDeniedException if session is expired", async () => {
      const expiredSession = createExpiredSession();
      mockRequest.cookies = { session: expiredSession.sessionId };
      (SessionService.getSession as jest.Mock).mockResolvedValue(expiredSession);

      await requireAuth(mockRequest as Request, mockResponse as Response, mockNext);

      expect(mockNext).toHaveBeenCalledWith(
        expect.objectContaining({ status: 401, message: "Session expired" }),
      );
      expect(SessionService.deleteSession).toHaveBeenCalledWith(expiredSession.sessionId);
    });

    it("should update last accessed time", async () => {
      const mockSession = createMockSession();
      mockRequest.cookies = { session: mockSession.sessionId };
      (SessionService.getSession as jest.Mock).mockResolvedValue(mockSession);
      (SessionService.updateLastAccessed as jest.Mock).mockResolvedValue(undefined);

      await requireAuth(mockRequest as Request, mockResponse as Response, mockNext);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(SessionService.updateLastAccessed).toHaveBeenCalledWith(mockSession);
    });

    it("logs a failed access update without the query parameters", async () => {
      const mockSession = createMockSession();
      mockRequest.cookies = { session: mockSession.sessionId };
      (SessionService.getSession as jest.Mock).mockResolvedValue(mockSession);
      (SessionService.updateLastAccessed as jest.Mock).mockRejectedValue(
        makeDrizzleError([new Date().toISOString(), mockSession.sessionId]),
      );

      await requireAuth(mockRequest as Request, mockResponse as Response, mockNext);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(mockNext).toHaveBeenCalledWith();
      expect(Logger.error).toHaveBeenCalledWith(
        "Failed to update session last accessed",
        expect.objectContaining({ error: expect.objectContaining({ code: "23505" }) }),
      );
      expect(JSON.stringify(jest.mocked(Logger.error).mock.calls)).not.toContain(
        mockSession.sessionId,
      );
    });
  });
});
