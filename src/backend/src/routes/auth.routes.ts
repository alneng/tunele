import express from "express";
import AuthController from "@/controllers/auth.controllers";

const router = express.Router();

// Initiate OIDC flow (store state and nonce)
router.post("/initiate", AuthController.initiateOIDC);

// OIDC authentication callback
router.post("/callback", AuthController.authenticate);

// Verify session
router.get("/verify", AuthController.verifySession);

// Logout
router.get("/logout", AuthController.logout);

export default router;
