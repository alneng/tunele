import express from "express";
import { isValidScore, isValidTimezoneString, validateInputs } from "@/utils/validation.utils";
import MainGameController from "@/controllers/main-game.controllers";

const router = express.Router();

router.get(
  "/dailySong",
  isValidTimezoneString("timeZone"),
  validateInputs,
  MainGameController.getDailySong,
);

router.get("/allSongs", MainGameController.getAllSongs);

router.post(
  "/stats",
  isValidTimezoneString("timeZone"),
  isValidScore(),
  validateInputs,
  MainGameController.postStats,
);

export default router;
