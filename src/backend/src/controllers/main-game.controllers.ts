import { Request, Response, NextFunction } from "express";
import MainGameService from "@/services/main-game.services";
import { dailySongQuerySchema, statsBodySchema } from "@/schemas/game.schemas";
import { localDateIn } from "@/utils/date.utils";
import { parseRequest } from "@/utils/validation.utils";

export default class MainGameController {
  static async getDailySong(req: Request, res: Response, next: NextFunction) {
    try {
      const { query } = parseRequest(req, { query: dailySongQuerySchema });

      const dailySong = await MainGameService.getDailySong(localDateIn(query.timeZone));
      return res.status(200).json(dailySong);
    } catch (error) {
      next(error);
    }
  }

  static async getAllSongs(_req: Request, res: Response, next: NextFunction) {
    try {
      const tracklist = await MainGameService.getAllSongs();
      return res.status(200).json({ tracklist });
    } catch (error) {
      next(error);
    }
  }

  static async postStats(req: Request, res: Response, next: NextFunction) {
    try {
      const { body } = parseRequest(req, { body: statsBodySchema });

      const status = await MainGameService.postStats(localDateIn(body.timeZone), body.score);
      return res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  }
}
