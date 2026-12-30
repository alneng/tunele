import express from "express";
import MainGameController from "@/controllers/main-game.controllers";

const router = express.Router();

router.get("/dailySong", MainGameController.getDailySong);

router.get("/allSongs", MainGameController.getAllSongs);

router.post("/stats", MainGameController.postStats);

export default router;
