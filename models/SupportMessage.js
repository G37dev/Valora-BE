const { DataTypes } = require("sequelize");
const sequelize = require("../config/database");

/**
 * Pesan dalam satu room support.
 * sender: 'user' | 'agent' | 'system' (auto-reply/greeting).
 * clientId: id yang digenerate app saat kirim — dedupe retry/
 * double-tap (idempotent send); null untuk pesan agent/system.
 */
const SupportMessage = sequelize.define(
  "SupportMessage",
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    conversationId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "conversation_id",
    },
    sender: {
      type: DataTypes.STRING(8),
      allowNull: false,
    },
    agentName: {
      // label yang tampil di bubble ("Vivi · Support")
      type: DataTypes.STRING(80),
      allowNull: true,
      field: "agent_name",
    },
    body: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    clientId: {
      type: DataTypes.STRING(64),
      allowNull: true,
      field: "client_id",
    },
  },
  {
    tableName: "support_messages",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: false,
  },
);

module.exports = SupportMessage;
