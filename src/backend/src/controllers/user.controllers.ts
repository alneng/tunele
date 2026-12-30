import { Request, Response, NextFunction } from "express";
import Logger from "@/lib/logger";
import { savedGameDataBodySchema, userParamsSchema } from "@/schemas/user-data.schemas";
import UserService from "@/services/user.services";
import { verifySessionForUserId } from "@/utils/auth.utils";
import { parseRequest } from "@/utils/validation.utils";

export default class UserController {
  /**
   * Get user data (session-based auth)
   */
  static async getUserData(req: Request, res: Response, next: NextFunction) {
    try {
      const {
        params: { id: userId },
      } = parseRequest(req, { params: userParamsSchema });
      const session = req.session!; // Session is guaranteed to be present by requireAuth middleware
      await verifySessionForUserId(session, userId);

      const { status, message } = await UserService.getUserData(userId);
      return res.status(status).json(message);
    } catch (error) {
      next(error);
    }
  }

  /**
   * Update user data (session-based auth)
   */
  static async updateUserData(req: Request, res: Response, next: NextFunction) {
    try {
      const {
        params: { id: userId },
        body: { data, invalid },
      } = parseRequest(req, { params: userParamsSchema, body: savedGameDataBodySchema });
      const session = req.session!; // Session is guaranteed to be present by requireAuth middleware

      await verifySessionForUserId(session, userId);
      if (invalid > 0) Logger.warn("Dropped invalid synced results", { userId, invalid });

      const { status, message } = await UserService.updateUserData(userId, data);
      return res.status(status).json(message);
    } catch (error) {
      next(error);
    }
  }
}
