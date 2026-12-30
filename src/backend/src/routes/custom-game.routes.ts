import express from "express";
import CustomGameController from "@/controllers/custom-game.controllers";

const router = express.Router();

router.get("/:playlistId/dailySong", CustomGameController.getDailySong);

router.get("/:playlistId/allSongs", CustomGameController.getAllSongs);

router.post("/:playlistId/stats", CustomGameController.postStats);

export default router;
