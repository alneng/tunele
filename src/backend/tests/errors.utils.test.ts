import { Request, Response } from "express";
import { DrizzleQueryError } from "drizzle-orm";
import pg from "pg";
import Logger from "@/lib/logger";
import { AccessDeniedException, HttpException, errorHandler } from "@/utils/errors.utils";

jest.mock("@/lib/logger");

const QUERY = 'insert into "users" ("google_sub", "email") values ($1, $2)';
const PARAMS = ["google-sub-secret", "person@example.com"];

function makeDrizzleError() {
  const pgError = new pg.DatabaseError(
    'duplicate key value violates unique constraint "users_pkey"',
    120,
    "error",
  );
  Object.assign(pgError, {
    code: "23505",
    constraint: "users_pkey",
    table: "users",
    column: "google_sub",
    detail: `Key (google_sub)=(${PARAMS[0]}) already exists.`,
  });
  return new DrizzleQueryError(QUERY, PARAMS, pgError);
}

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
    for (const secret of [...PARAMS, QUERY, error.message, "already exists"]) {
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
  ])("passes an $kind status and message through", ({ error, body }) => {
    const { res } = runHandler(error);

    expect(res.status).toHaveBeenCalledWith(error.status);
    expect(res.json).toHaveBeenCalledWith(body);
    expect(Logger.error).not.toHaveBeenCalled();
  });
});
