const { DataTypes } = require("sequelize");
const sequelize = require("../config/database");

/**
 * Satu room chat support per user per "issue".
 * - status 'open'    : thread aktif, user bisa kirim pesan
 * - status 'resolved': di-resolve agent — read-only di sisi user;
 *                      pesan baru dari user membuat room baru.
 *
 * lastMessageAt/lastMessagePreview di-cache di row ini supaya
 * inbox admin tidak perlu join/agregasi per room.
 * agentLastReadAt & userLastReadAt dipakai untuk hitung unread
 * kedua arah (badge inbox admin, badge di app).
 */
const SupportConversation = sequelize.define(
  "SupportConversation",
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    coreId: {
      type: DataTypes.STRING,
      allowNull: false,
      field: "core_id",
    },
    status: {
      // 'open' | 'resolved'
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: "open",
    },
    subject: {
      // potongan pesan pertama — judul room di inbox admin
      type: DataTypes.STRING(120),
      allowNull: true,
    },
    assignedTo: {
      // nama agent yang terakhir menangani (untuk display)
      type: DataTypes.STRING(80),
      allowNull: true,
      field: "assigned_to",
    },
    lastMessageAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: "last_message_at",
    },
    lastMessagePreview: {
      type: DataTypes.STRING(160),
      allowNull: true,
      field: "last_message_preview",
    },
    agentLastReadAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: "agent_last_read_at",
    },
    userLastReadAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: "user_last_read_at",
    },
    closedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      field: "closed_at",
    },
  },
  {
    tableName: "support_conversations",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
  },
);

module.exports = SupportConversation;
