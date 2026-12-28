import express from "express";
import UserController from "@/controllers/user.controllers";
import { requireAuth } from "@/middleware/auth.middleware";

const router = express.Router();

// Session-based auth routes
router.get("/:id/fetch-data", requireAuth, UserController.getUserData);

router.post("/:id/post-data", requireAuth, UserController.updateUserData);

export default router;
