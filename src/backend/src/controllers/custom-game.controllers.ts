import { Request, Response, NextFunction } from "express";
import CustomGameService from "@/services/custom-game.services";
import { localDateIn } from "@/utils/date.utils";

export default class CustomGameController {
  static async getDailySong(req: Request, res: Response, next: NextFunction) {
    try {
      const playlistId = req.params.playlistId;
      const timeZone = req.query.timeZone;
      const localDate = localDateIn(timeZone as string);
      const refreshFlag = req.query.r === "1";

      const dailySong = await CustomGameService.getDailySong(playlistId, localDate, refreshFlag);
      return res.status(200).json(dailySong);
    } catch (error) {
      next(error);
    }
  }

  static async getAllSongs(req: Request, res: Response, next: NextFunction) {
    try {
      const playlistId = req.params.playlistId;

      const tracklist = await CustomGameService.getAllSongs(playlistId);
      return res.status(200).json({ tracklist });
    } catch (error) {
      next(error);
    }
  }

  static async postStats(req: Request, res: Response, next: NextFunction) {
    try {
      const playlistId = req.params.playlistId;
      const { score, timeZone } = req.body;
      const localDate = localDateIn(timeZone);

      const status = await CustomGameService.postStats(playlistId, localDate, score);
      return res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  }
}
