import express from "express";
import { isValidScore, isValidTimezone, validateInputs } from "@/utils/validation.utils";
import MainGameController from "@/controllers/main-game.controllers";

const router = express.Router();

router.get("/dailySong", isValidTimezone("query"), validateInputs, MainGameController.getDailySong);

router.get("/allSongs", MainGameController.getAllSongs);

router.post(
  "/stats",
  isValidTimezone("body"),
  isValidScore(),
  validateInputs,
  MainGameController.postStats,
);

export default router;
