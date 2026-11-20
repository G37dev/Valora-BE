/*
 * Live chat CS — user endpoints (verifyToken) + agent endpoints
 * (x-admin-key). Model room: 1 conversation 'open' aktif per user;
 * 'resolved' jadi read-only di sisi user, chat berikutnya bikin room baru.
 *
 * Polling incremental: GET messages?after=<lastId> hanya balikin
 * pesan baru — murah untuk polling 3-4 detik.
 */

const { Op } = require("sequelize");
const {
  sequelize,
  SupportConversation,
  SupportMessage,
  User,
} = require("../models");
const { sendPushToUser } = require("../services/pushService");

const GREETING_BODY =
  "Halo! Terima kasih sudah menghubungi Valora Support. Ceritakan kendala atau pertanyaanmu — tim kami akan segera membalas.";

// Auto-reply setelah pesan PERTAMA user di room — ekspektasi
// "admin sedang online membantu yang lain, tunggu sebentar".
const AUTO_REPLY_BODY =
  "Terima kasih, pesanmu sudah kami terima! 🙏 Tim Customer Service Valora akan segera online dan membalas — mohon tunggu sebentar ya. Sambil menunggu, kamu bisa tambahkan detail kendala atau info transaksi terkait supaya kami bisa membantu lebih cepat.";

const AUTO_REPLY_NAME = "Valora Assistant";

const DEFAULT_AGENT_NAME = "Valora Support";
const MAX_BODY = 2000;
const MAX_PAGE = 100;

// Timestamp attr bernama created_at (timestamps rename), bukan createdAt.
const msgTs = (m) => m.getDataValue("created_at");

function serializeMessage(m) {
  return {
    id: m.id,
    sender: m.sender,
    agentName: m.agentName || undefined,
    body: m.body,
    createdAt: msgTs(m),
  };
}

function serializeConversation(c, extra = {}) {
  return {
    id: c.id,
    status: c.status,
    subject: c.subject || undefined,
    assignedTo: c.assignedTo || undefined,
    lastMessageAt: c.lastMessageAt,
    lastMessagePreview: c.lastMessagePreview || undefined,
    createdAt: c.createdAt,
    ...extra,
  };
}

async function unreadWhere(conversationId, senders, lastReadAt) {
  const where = {
    conversationId,
    sender: { [Op.in]: senders },
  };
  if (lastReadAt) where.createdAt = { [Op.gt]: lastReadAt };
  return SupportMessage.count({ where });
}

async function findOwnedConversation(id, coreId) {
  const convo = await SupportConversation.findByPk(id);
  if (!convo || convo.coreId !== coreId) return null;
  return convo;
}

async function touchConversation(convo, message) {
  convo.lastMessageAt = msgTs(message);
  convo.lastMessagePreview = message.body.slice(0, 140);
  if (!convo.subject && message.sender === "user") {
    convo.subject = message.body.slice(0, 100);
  }
  await convo.save();
}

async function insertMessage(conversationId, { sender, body, agentName, clientId }) {
  const message = await SupportMessage.create({
    conversationId,
    sender,
    agentName: agentName || null,
    body,
    clientId: clientId || null,
  });
  const convo = await SupportConversation.findByPk(conversationId);
  await touchConversation(convo, message);
  return { message, convo };
}

// ============================================================
// USER SIDE
// ============================================================

// POST /conversations — ambil room open milik user, atau buat baru
// (dengan greeting system sebagai bubble pertama).
exports.getOrCreateOpenConversation = async (req, res) => {
  try {
    const coreId = req.user.coreId;
    let convo = await SupportConversation.findOne({
      where: { coreId, status: "open" },
      order: [["id", "DESC"]],
    });

    let isNew = false;
    if (!convo) {
      convo = await SupportConversation.create({ coreId });
      const { message } = await insertMessage(convo.id, {
        sender: "system",
        body: GREETING_BODY,
      });
      convo.userLastReadAt = msgTs(message);
      await convo.save();
      isNew = true;
    }

    res.json({
      success: true,
      data: serializeConversation(convo, { isNew }),
    });
  } catch (e) {
    console.error("support getOrCreate:", e);
    res.status(500).json({ success: false, message: "Gagal membuka chat" });
  }
};

// GET /conversations — riwayat room milik user (open + resolved)
exports.listUserConversations = async (req, res) => {
  try {
    const coreId = req.user.coreId;
    const rows = await SupportConversation.findAll({
      where: { coreId },
      order: [["lastMessageAt", "DESC"]],
      limit: 30,
    });

    const data = await Promise.all(
      rows.map(async (c) =>
        serializeConversation(c, {
          unreadCount: await unreadWhere(
            c.id,
            ["agent", "system"],
            c.userLastReadAt,
          ),
        }),
      ),
    );

    res.json({ success: true, data });
  } catch (e) {
    console.error("support listUser:", e);
    res.status(500).json({ success: false, message: "Gagal memuat chat" });
  }
};

// GET /conversations/:id/messages?after=<id>&limit=<n>
async function getMessagesHandler(req, res, convo) {
  const after = parseInt(req.query.after, 10);
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, MAX_PAGE);

  let rows;
  if (Number.isFinite(after) && after > 0) {
    rows = await SupportMessage.findAll({
      where: { conversationId: convo.id, id: { [Op.gt]: after } },
      order: [["id", "ASC"]],
      limit,
    });
  } else {
    const latest = await SupportMessage.findAll({
      where: { conversationId: convo.id },
      order: [["id", "DESC"]],
      limit,
    });
    rows = latest.reverse();
  }

  res.json({
    success: true,
    data: {
      conversation: serializeConversation(convo),
      messages: rows.map(serializeMessage),
    },
  });
}

exports.getUserMessages = async (req, res) => {
  try {
    const convo = await findOwnedConversation(req.params.id, req.user.coreId);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    await getMessagesHandler(req, res, convo);
  } catch (e) {
    console.error("support getUserMessages:", e);
    res.status(500).json({ success: false, message: "Gagal memuat pesan" });
  }
};

// POST /conversations/:id/messages { body, clientId }
exports.sendUserMessage = async (req, res) => {
  try {
    const convo = await findOwnedConversation(req.params.id, req.user.coreId);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    if (convo.status !== "open") {
      return res.status(409).json({
        success: false,
        code: "CONVERSATION_RESOLVED",
        message: "Percakapan ini sudah selesai. Mulai chat baru.",
      });
    }

    const body = String(req.body?.body || "").trim();
    if (!body) {
      return res
        .status(400)
        .json({ success: false, message: "Pesan tidak boleh kosong" });
    }
    if (body.length > MAX_BODY) {
      return res
        .status(400)
        .json({ success: false, message: "Pesan terlalu panjang" });
    }

    const clientId = String(req.body?.clientId || "").slice(0, 64) || null;
    if (clientId) {
      const dup = await SupportMessage.findOne({
        where: { conversationId: convo.id, clientId },
      });
      if (dup) {
        return res.json({ success: true, data: serializeMessage(dup), deduped: true });
      }
    }

    const { message } = await insertMessage(convo.id, {
      sender: "user",
      body,
      clientId,
    });
    convo.userLastReadAt = msgTs(message);
    await convo.save();

    // Pesan user pertama di room → auto-reply "tunggu admin online".
    const userMsgCount = await SupportMessage.count({
      where: { conversationId: convo.id, sender: "user" },
    });
    if (userMsgCount === 1) {
      await insertMessage(convo.id, {
        sender: "agent",
        agentName: AUTO_REPLY_NAME,
        body: AUTO_REPLY_BODY,
      });
    }

    res.json({ success: true, data: serializeMessage(message) });
  } catch (e) {
    console.error("support sendUserMessage:", e);
    res.status(500).json({ success: false, message: "Gagal mengirim pesan" });
  }
};

// POST /conversations/:id/read — user menandai sudah baca
exports.markReadUser = async (req, res) => {
  try {
    const convo = await findOwnedConversation(req.params.id, req.user.coreId);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    convo.userLastReadAt = new Date();
    await convo.save();
    res.json({ success: true });
  } catch (e) {
    console.error("support markReadUser:", e);
    res.status(500).json({ success: false, message: "Gagal menandai baca" });
  }
};

// ============================================================
// AGENT SIDE (x-admin-key)
// ============================================================

// GET /admin/conversations?status=open|resolved|all&q=<nama/email>
exports.adminListConversations = async (req, res) => {
  try {
    const status = String(req.query.status || "open");
    const q = String(req.query.q || "").trim();
    const where = {};
    if (status === "open" || status === "resolved") where.status = status;

    const userWhere = q
      ? {
          [Op.or]: [
            { email: { [Op.iLike]: `%${q}%` } },
            { firstName: { [Op.iLike]: `%${q}%` } },
            { lastName: { [Op.iLike]: `%${q}%` } },
          ],
        }
      : undefined;

    const rows = await SupportConversation.findAll({
      where,
      include: [
        {
          model: User,
          as: "user",
          attributes: ["coreId", "firstName", "lastName", "email", "avatarUrl"],
          where: userWhere,
          required: q ? true : false,
        },
      ],
      attributes: {
        include: [
          [
            sequelize.literal(`(
              SELECT COUNT(*) FROM support_messages m
              WHERE m.conversation_id = "SupportConversation"."id"
                AND m.sender = 'user'
                AND (
                  "SupportConversation"."agent_last_read_at" IS NULL
                  OR m.created_at > "SupportConversation"."agent_last_read_at"
                )
            )`),
            "unreadCount",
          ],
        ],
      },
      order: [
        ["status", "ASC"], // 'open' < 'resolved'
        ["lastMessageAt", "DESC"],
      ],
      limit: 100,
    });

    const data = rows.map((c) =>
      serializeConversation(c, {
        unreadCount: Number(c.get("unreadCount") || 0),
        user: c.user
          ? {
              coreId: c.user.coreId,
              name:
                [c.user.firstName, c.user.lastName]
                  .filter(Boolean)
                  .join(" ") || c.user.email,
              email: c.user.email,
              avatarUrl: c.user.avatarUrl || undefined,
            }
          : undefined,
      }),
    );

    res.json({ success: true, data });
  } catch (e) {
    console.error("support adminList:", e);
    res.status(500).json({ success: false, message: "Gagal memuat inbox" });
  }
};

exports.adminGetMessages = async (req, res) => {
  try {
    const convo = await SupportConversation.findByPk(req.params.id);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    await getMessagesHandler(req, res, convo);
  } catch (e) {
    console.error("support adminGetMessages:", e);
    res.status(500).json({ success: false, message: "Gagal memuat pesan" });
  }
};

// POST /admin/conversations/:id/messages { body, agentName }
exports.adminReply = async (req, res) => {
  try {
    const convo = await SupportConversation.findByPk(req.params.id);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }

    const body = String(req.body?.body || "").trim();
    if (!body) {
      return res
        .status(400)
        .json({ success: false, message: "Pesan tidak boleh kosong" });
    }
    if (body.length > MAX_BODY) {
      return res
        .status(400)
        .json({ success: false, message: "Pesan terlalu panjang" });
    }

    const agentName =
      String(req.body?.agentName || "").trim().slice(0, 80) ||
      DEFAULT_AGENT_NAME;

    const { message } = await insertMessage(convo.id, {
      sender: "agent",
      body,
      agentName,
    });
    convo.assignedTo = agentName;
    convo.agentLastReadAt = msgTs(message);
    await convo.save();

    // Jangan gagalkan reply kalau push error — reply tetap terkirim.
    try {
      await sendPushToUser(convo.coreId, {
        title: `${agentName}`,
        body: body.slice(0, 120),
        data: { type: "support", conversationId: convo.id },
      });
    } catch (pushErr) {
      console.error("support reply push:", pushErr);
    }

    res.json({ success: true, data: serializeMessage(message) });
  } catch (e) {
    console.error("support adminReply:", e);
    res.status(500).json({ success: false, message: "Gagal mengirim balasan" });
  }
};

// POST /admin/conversations/:id/read
exports.adminMarkRead = async (req, res) => {
  try {
    const convo = await SupportConversation.findByPk(req.params.id);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    convo.agentLastReadAt = new Date();
    await convo.save();
    res.json({ success: true });
  } catch (e) {
    console.error("support adminMarkRead:", e);
    res.status(500).json({ success: false, message: "Gagal menandai baca" });
  }
};

// POST /admin/conversations/:id/resolve | /reopen
exports.adminResolve = async (req, res) => {
  try {
    const convo = await SupportConversation.findByPk(req.params.id);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    convo.status = "resolved";
    convo.closedAt = new Date();
    await convo.save();

    await insertMessage(convo.id, {
      sender: "system",
      body: "Percakapan ini ditandai selesai oleh tim support. Mulai chat baru kapan saja jika ada pertanyaan lain.",
    });

    res.json({ success: true, data: serializeConversation(convo) });
  } catch (e) {
    console.error("support adminResolve:", e);
    res.status(500).json({ success: false, message: "Gagal menutup chat" });
  }
};

exports.adminReopen = async (req, res) => {
  try {
    const convo = await SupportConversation.findByPk(req.params.id);
    if (!convo) {
      return res
        .status(404)
        .json({ success: false, message: "Chat tidak ditemukan" });
    }
    convo.status = "open";
    convo.closedAt = null;
    await convo.save();
    res.json({ success: true, data: serializeConversation(convo) });
  } catch (e) {
    console.error("support adminReopen:", e);
    res.status(500).json({ success: false, message: "Gagal membuka chat" });
  }
};
