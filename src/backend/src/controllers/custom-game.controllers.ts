import { Request, Response, NextFunction } from "express";
import CustomGameService from "@/services/custom-game.services";
import {
  customDailySongQuerySchema,
  playlistParamsSchema,
  statsBodySchema,
} from "@/schemas/game.schemas";
import { localDateIn } from "@/utils/date.utils";
import { parseRequest } from "@/utils/validation.utils";

export default class CustomGameController {
  static async getDailySong(req: Request, res: Response, next: NextFunction) {
    try {
      const { params, query } = parseRequest(req, {
        params: playlistParamsSchema,
        query: customDailySongQuerySchema,
      });

      const dailySong = await CustomGameService.getDailySong(
        params.playlistId,
        localDateIn(query.timeZone),
        query.r,
      );
      return res.status(200).json(dailySong);
    } catch (error) {
      next(error);
    }
  }

  static async getAllSongs(req: Request, res: Response, next: NextFunction) {
    try {
      const { params } = parseRequest(req, { params: playlistParamsSchema });

      const tracklist = await CustomGameService.getAllSongs(params.playlistId);
      return res.status(200).json({ tracklist });
    } catch (error) {
      next(error);
    }
  }

  static async postStats(req: Request, res: Response, next: NextFunction) {
    try {
      const { params, body } = parseRequest(req, {
        params: playlistParamsSchema,
        body: statsBodySchema,
      });

      const status = await CustomGameService.postStats(
        params.playlistId,
        localDateIn(body.timeZone),
        body.score,
      );
      return res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  }
}
