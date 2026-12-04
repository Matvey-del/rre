import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { db } from './db.js';
import { decryptSession } from './crypto.js';

const clients = new Map();

function credentials() {
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = process.env.TG_API_HASH || '';
  if (!Number.isInteger(apiId) || apiId <= 0 || !apiHash || apiHash.includes('PASTE_NEW')) {
    throw new Error('Заполни TG_API_ID и TG_API_HASH в файле .env. Используй новый API Hash после ротации старого.');
  }
  return { apiId, apiHash };
}

export function createTelegramClient(sessionString = '') {
  const { apiId, apiHash } = credentials();
  return new TelegramClient(new StringSession(sessionString), apiId, apiHash, {
    connectionRetries: 5,
    retryDelay: 1000,
    autoReconnect: true,
    catchUp: true,
  });
}

export async function getTelegramClient(userId) {
  const cached = clients.get(Number(userId));
  if (cached?.connected) return cached.client;

  const row = db.prepare('SELECT encrypted_session FROM telegram_sessions WHERE user_id = ?').get(userId);
  if (!row) throw new Error('Telegram session not found. Please sign in again.');

  const sessionString = decryptSession(row.encrypted_session);
  const client = createTelegramClient(sessionString);
  await client.connect();
  await client.getMe();
  clients.set(Number(userId), { client, connected: true });
  return client;
}

export function rememberTelegramClient(userId, client) {
  clients.set(Number(userId), { client, connected: true });
}

export async function disconnectTelegramClient(userId) {
  const entry = clients.get(Number(userId));
  if (entry) {
    clients.delete(Number(userId));
    try { await entry.client.disconnect(); } catch { /* best effort */ }
  }
}

export function getTelegramPeerFromDialogs(dialogs, requestedId) {
  const match = dialogs.find((dialog) => String(dialog.id) === String(requestedId));
  if (!match?.entity) return null;
  return match.entity;
}

function isoTelegramDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  const date = new Date(numeric > 1e12 ? numeric : numeric * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function mapDialog(dialog) {
  const entity = dialog.entity || {};
  const id = String(dialog.id ?? entity.id ?? '');
  const isUser = Boolean(dialog.isUser || entity.className === 'User');
  const isChannel = Boolean(dialog.isChannel || entity.className === 'Channel');
  const isGroup = Boolean(dialog.isGroup || entity.className === 'Chat' || isChannel);
  const title = dialog.title
    || [entity.firstName, entity.lastName].filter(Boolean).join(' ')
    || entity.title
    || (entity.username ? `@${entity.username}` : 'Telegram');
  const lastMessage = dialog.message;
  return {
    id,
    title,
    username: entity.username || null,
    kind: isUser ? 'private' : (isChannel ? 'channel' : (isGroup ? 'group' : 'chat')),
    verified: Boolean(entity.verified),
    unreadCount: Number(dialog.unreadCount || 0),
    lastMessage: lastMessage?.message || '',
    lastMessageDate: isoTelegramDate(lastMessage?.date),
    lastMessageOut: Boolean(lastMessage?.out),
    entityId: String(entity.id ?? id),
  };
}

export function mapMessage(message) {
  const mediaClass = message.media?.className || message.media?._ || null;
  return {
    id: String(message.id),
    text: message.message || '',
    date: isoTelegramDate(message.date),
    out: Boolean(message.out),
    senderId: message.senderId ? String(message.senderId) : null,
    hasMedia: Boolean(message.media),
    mediaType: mediaClass ? String(mediaClass).replace('MessageMedia', '').toLowerCase() : null,
    views: message.views == null ? null : Number(message.views),
  };
}
