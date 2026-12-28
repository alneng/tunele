import type { Request } from "express";
import type { z } from "zod";
import { ValidationException, type RequestIssue } from "@/utils/errors.utils";

type RequestSchemas = Partial<Record<RequestIssue["location"], z.ZodType>>;

type ParsedRequest<S extends RequestSchemas> = {
  [K in keyof S]: S[K] extends z.ZodType<infer Output> ? Output : never;
};

function formatPath(path: PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : `${i > 0 ? "." : ""}${String(key)}`))
    .join("");
}

/**
 * Checks each part of the request that has a schema and returns the parsed values. Handlers should
 * read input only from the result, so none of it can be used unchecked.
 *
 * @throws ValidationException listing every issue found in any part
 */
export function parseRequest<S extends RequestSchemas>(req: Request, schemas: S): ParsedRequest<S> {
  const parsed: Partial<Record<RequestIssue["location"], unknown>> = {};
  const issues: RequestIssue[] = [];

  for (const location of ["params", "query", "body"] as const) {
    const result = schemas[location]?.safeParse(req[location]);
    if (!result) continue;
    if (result.success) {
      parsed[location] = result.data;
      continue;
    }
    for (const { message, path } of result.error.issues) {
      issues.push({
        type: "field",
        msg: message,
        location,
        ...(path.length > 0 && { path: formatPath(path) }),
      });
    }
  }

  if (issues.length > 0) throw new ValidationException(issues);
  return parsed as ParsedRequest<S>;
}
