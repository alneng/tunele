import { z } from "zod";

export const googleTokenResponseSchema = z.object({
  id_token: z.string().min(1),
  // Google sends it only when the user grants consent, not on every sign-in.
  refresh_token: z.string().optional(),
});
