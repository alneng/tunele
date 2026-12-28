import { Request, Response, NextFunction } from "express";
import MainGameService from "@/services/main-game.services";
import { localDateIn } from "@/utils/date.utils";

export default class MainGameController {
  static async getDailySong(req: Request, res: Response, next: NextFunction) {
    try {
      const timeZone = req.query.timeZone;
      const localDate = localDateIn(timeZone as string);

      const dailySong = await MainGameService.getDailySong(localDate);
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
      const { score, timeZone } = req.body;
      const localDate = localDateIn(timeZone);

      const status = await MainGameService.postStats(localDate, score);
      return res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  }
}
