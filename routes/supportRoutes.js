/*
 * Live chat Customer Service.
 *
 * User (Authorization: Bearer <JWT>):
 *   POST /api/support/conversations            -> room open milik user (create-if-absent)
 *   GET  /api/support/conversations            -> riwayat room + unread badge
 *   GET  /api/support/conversations/:id/messages?after=<id>&limit=<n>
 *   POST /api/support/conversations/:id/messages { body, clientId }
 *   POST /api/support/conversations/:id/read
 *
 * Admin/agent (header x-admin-key):
 *   GET  /api/support/admin/conversations?status=&q=
 *   GET  /api/support/admin/conversations/:id/messages?after=
 *   POST /api/support/admin/conversations/:id/messages { body, agentName }
 *   POST /api/support/admin/conversations/:id/read
 *   POST /api/support/admin/conversations/:id/resolve | /reopen
 *
 * Admin key: env SUPPORT_ADMIN_KEY, atau — bila tidak diset —
 * sha256(JWT_SECRET)[0:24] (pola yang sama seperti x-clock-key).
 */

const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const ctrl = require("../controllers/supportController");
const { verifyToken } = require("../middlewares/auth");
const rateLimit = require("../middleware/rateLimit");

function expectedKey() {
  if (process.env.SUPPORT_ADMIN_KEY) return process.env.SUPPORT_ADMIN_KEY;
  const secret = process.env.JWT_SECRET || "Valoracore77!";
  return crypto.createHash("sha256").update(secret).digest("hex").slice(0, 24);
}

function adminAuth(req, res, next) {
  const key = req.headers["x-admin-key"];
  if (!key || key !== expectedKey()) {
    return res
      .status(403)
      .json({ success: false, message: "Admin key tidak valid." });
  }
  next();
}

const coreKey = (req) => req.user?.coreId || req.ip;

// ---------- USER ----------
router.post(
  "/conversations",
  verifyToken,
  rateLimit({ windowMs: 60_000, max: 15, keyFn: coreKey }),
  ctrl.getOrCreateOpenConversation,
);
router.get("/conversations", verifyToken, ctrl.listUserConversations);
router.get("/conversations/:id/messages", verifyToken, ctrl.getUserMessages);
router.post(
  "/conversations/:id/messages",
  verifyToken,
  rateLimit({ windowMs: 60_000, max: 60, keyFn: coreKey }),
  ctrl.sendUserMessage,
);
router.post("/conversations/:id/read", verifyToken, ctrl.markReadUser);

// ---------- ADMIN ----------
router.get("/admin/conversations", adminAuth, ctrl.adminListConversations);
router.get(
  "/admin/conversations/:id/messages",
  adminAuth,
  ctrl.adminGetMessages,
);
router.post(
  "/admin/conversations/:id/messages",
  adminAuth,
  rateLimit({ windowMs: 60_000, max: 120 }),
  ctrl.adminReply,
);
router.post("/admin/conversations/:id/read", adminAuth, ctrl.adminMarkRead);
router.post(
  "/admin/conversations/:id/resolve",
  adminAuth,
  ctrl.adminResolve,
);
router.post("/admin/conversations/:id/reopen", adminAuth, ctrl.adminReopen);

module.exports = router;
