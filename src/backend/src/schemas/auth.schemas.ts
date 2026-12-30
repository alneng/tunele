import { z } from "zod";

const token = (max: number) => z.string().min(1).max(max);

export const initiateOIDCBodySchema = z.object({
  state: token(1024),
  nonce: token(1024),
});

export const oidcCallbackBodySchema = z.object({
  code: token(2048),
  state: token(1024),
  nonce: token(1024),
  code_verifier: token(1024),
});
