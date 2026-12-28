import { Request, Response } from "express";
import Logger from "@/lib/logger";
import { SpotifyApiError } from "spotify-audio-previews";
import {
  AccessDeniedException,
  HttpException,
  ValidationException,
  describeError,
  errorHandler,
} from "@/utils/errors.utils";
import {
  FAILED_QUERY,
  FAILED_QUERY_PARAMS,
  makeDrizzleError,
} from "@test/fixtures/errors.fixtures";

jest.mock("@/lib/logger");

function runHandler(error: unknown) {
  const req = { method: "POST", path: "/api/thing", ip: "203.0.113.7" } as Request;
  const res = {
    headersSent: false,
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const next = jest.fn();
  expect(() => errorHandler(error, req, res as unknown as Response, next)).not.toThrow();
  return { res, next };
}

describe("errorHandler", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("answers a database error with a generic 500 and logs only identifying fields", () => {
    const error = makeDrizzleError();

    const { res } = runHandler(error);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ message: "Internal server error" });
    expect(Logger.error).toHaveBeenCalledWith(expect.any(String), {
      error: {
        name: "DrizzleQueryError",
        code: "23505",
        constraint: "users_pkey",
        table: "users",
        column: "google_sub",
      },
      method: "POST",
      path: "/api/thing",
      requestMetadata: { ipAddress: "203.0.113.7" },
    });
    const logged = JSON.stringify(jest.mocked(Logger.error).mock.calls);
    for (const secret of [...FAILED_QUERY_PARAMS, FAILED_QUERY, error.message, "already exists"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("answers a plain error with a generic 500 and logs its name and message", () => {
    const { res } = runHandler(new TypeError("cannot read x of undefined"));

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ message: "Internal server error" });
    expect(Logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        error: { name: "TypeError", message: "cannot read x of undefined" },
      }),
    );
  });

  it.each([
    {
      kind: "HttpException",
      error: new HttpException(404, "Not here"),
      body: { message: "Not here" },
    },
    {
      kind: "AccessDeniedException",
      error: new AccessDeniedException(401, "Session expired", true),
      body: { message: "Session expired", retry: true },
    },
    {
      kind: "ValidationException",
      error: new ValidationException([{ type: "field", msg: "Required", location: "body" }]),
      body: {
        message: "Invalid request",
        errors: [{ type: "field", msg: "Required", location: "body" }],
      },
    },
  ])("passes an $kind status and message through", ({ error, body }) => {
    const { res } = runHandler(error);

    expect(res.status).toHaveBeenCalledWith(error.status);
    expect(res.json).toHaveBeenCalledWith(body);
    expect(Logger.error).not.toHaveBeenCalled();
  });
});

describe("describeError", () => {
  it.each([
    {
      kind: "an HTTP client error with a status",
      error: new SpotifyApiError("Too many requests", 429),
      summary: {
        name: "SpotifyApiError",
        message: "Spotify API error: Too many requests (Status: 429)",
        statusCode: 429,
      },
    },
    { kind: "a non-error value", error: "boom", summary: { name: "string" } },
  ])("summarizes $kind", ({ error, summary }) => {
    expect(describeError(error)).toStrictEqual(summary);
  });
});
