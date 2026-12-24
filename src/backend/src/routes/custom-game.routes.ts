import express from "express";
import { param } from "express-validator";
import { validateInputs } from "@/utils/validation.utils";
import { isValidPlaylistId, isValidScore, isValidTimezone } from "@/utils/validation.utils";
import CustomGameController from "@/controllers/custom-game.controllers";

const router = express.Router();

router.get(
  "/:playlistId/dailySong",
  isValidPlaylistId(param("playlistId")),
  isValidTimezone("query"),
  validateInputs,
  CustomGameController.getDailySong,
);

router.get(
  "/:playlistId/allSongs",
  isValidPlaylistId(param("playlistId")),
  validateInputs,
  CustomGameController.getAllSongs,
);

router.post(
  "/:playlistId/stats",
  isValidPlaylistId(param("playlistId")),
  isValidTimezone("body"),
  isValidScore(),
  validateInputs,
  CustomGameController.postStats,
);

export default router;
