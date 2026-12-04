import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { Api } from 'teleproto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { db, cleanupExpiredSessions } from './db.js';
import { encryptSession, newOpaqueToken, hashToken, safeJson } from './crypto.js';
import {
  createTelegramClient,
  getTelegramClient,
  rememberTelegramClient,
  disconnectTelegramClient,
  getTelegramPeerFromDialogs,
  mapDialog,
  mapMessage,
} from './telegram.js';

const app = express();
const port = Number(process.env.PORT || 3001);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pendingLogins = new Map();
const QN_PER_STAR = Math.max(1, Number(process.env.QN_PER_STAR || 4));
const STARTER_QN = 2500;

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 12, standardHeaders: true, legacyHeaders: false });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 180, standardHeaders: true, legacyHeaders: false });
const mediaUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
app.use('/api', apiLimiter);

function safeError(error) {
  const raw = String(error?.errorMessage || error?.message || 'Unknown error');
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const known = {
    PHONE_CODE_INVALID: 'Неверный код Telegram. Проверь код и попробуй снова.',
    PHONE_CODE_EXPIRED: 'Код Telegram устарел. Запроси новый код.',
    PHONE_NUMBER_INVALID: 'Неверный номер телефона.',
    PASSWORD_HASH_INVALID: 'Неверный пароль двухэтапной проверки Telegram.',
    SESSION_PASSWORD_NEEDED: 'Для аккаунта требуется пароль двухэтапной проверки.',
    FLOOD_WAIT: 'Telegram временно ограничил запросы. Попробуй немного позже.',
    AUTH_KEY_UNREGISTERED: 'Сессия Telegram отозвана. Войди снова.',
  };
  for (const [needle, message] of Object.entries(known)) {
    if (normalized.toUpperCase().includes(needle)) return message;
  }
  return normalized.slice(0, 240) || 'Не удалось выполнить запрос.';
}

function notifyPending(pending) {
  pending.events.emit('change');
}

function requestPendingInput(pending, stage, info = null) {
  pending.stage = stage;
  pending.info = info;
  notifyPending(pending);
  return new Promise((resolve) => {
    pending.resolveInput = (value) => {
      pending.resolveInput = null;
      resolve(value);
    };
  });
}

function waitForStages(pending, accepted, timeoutMs = 45000) {
  if (accepted.includes(pending.stage)) return Promise.resolve(pending.stage);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.events.off('change', check);
      reject(new Error('Telegram не ответил вовремя. Попробуй начать авторизацию ещё раз.'));
    }, timeoutMs);
    const check = () => {
      if (!accepted.includes(pending.stage)) return;
      clearTimeout(timer);
      pending.events.off('change', check);
      resolve(pending.stage);
    };
    pending.events.on('change', check);
  });
}

function userView(user) {
  const wallet = db.prepare('SELECT balance FROM wallets WHERE user_id = ?').get(user.id);
  return {
    id: user.id,
    telegramUserId: user.telegram_user_id,
    username: user.username,
    firstName: user.first_name,
    lastName: user.last_name,
    phone: user.phone,
    balance: Number(wallet?.balance || 0),
  };
}

function registerTelegramUser(me, encryptedSession) {
  const telegramId = String(me.id);
  const username = me.username || null;
  const firstName = me.firstName || null;
  const lastName = me.lastName || null;
  const phone = me.phone || null;

  const transaction = db.transaction(() => {
    db.prepare(`
      INSERT INTO users (telegram_user_id, username, first_name, last_name, phone)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(telegram_user_id) DO UPDATE SET
        username = excluded.username,
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        phone = excluded.phone,
        updated_at = CURRENT_TIMESTAMP
    `).run(telegramId, username, firstName, lastName, phone);

    const user = db.prepare('SELECT * FROM users WHERE telegram_user_id = ?').get(telegramId);
    const wallet = db.prepare('SELECT balance FROM wallets WHERE user_id = ?').get(user.id);
    if (!wallet) {
      db.prepare('INSERT INTO wallets (user_id, balance) VALUES (?, ?)').run(user.id, STARTER_QN);
      db.prepare(`INSERT INTO wallet_ledger (user_id, amount, balance_after, type, description)
                  VALUES (?, ?, ?, 'welcome', 'Стартовый баланс QNOK')`)
        .run(user.id, STARTER_QN, STARTER_QN);
    }
    db.prepare(`
      INSERT INTO telegram_sessions (user_id, encrypted_session)
      VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        encrypted_session = excluded.encrypted_session,
        updated_at = CURRENT_TIMESTAMP
    `).run(user.id, encryptedSession);
    return user;
  });
  return transaction();
}

function requireAuth(req, res, next) {
  const token = req.cookies?.qnok_session;
  if (!token) return res.status(401).json({ error: 'Требуется авторизация.' });
  const session = db.prepare(`
    SELECT ws.user_id, u.* FROM web_sessions ws
    JOIN users u ON u.id = ws.user_id
    WHERE ws.token_hash = ? AND ws.expires_at > ?
  `).get(hashToken(token), Date.now());
  if (!session) {
    res.clearCookie('qnok_session', { path: '/' });
    return res.status(401).json({ error: 'Сессия истекла. Войди снова.' });
  }
  req.user = session;
  next();
}

function makeWebSession(userId) {
  const token = newOpaqueToken();
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  db.prepare('INSERT INTO web_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(hashToken(token), userId, expiresAt);
  return { token, expiresAt };
}

function setSessionCookie(res, token, expiresAt) {
  res.cookie('qnok_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.QNOK_HTTPS === '1',
    path: '/',
    expires: new Date(expiresAt),
  });
}

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'qnok', telegramLibrary: 'teleproto' }));

app.post('/api/auth/start', authLimiter, async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  if (!/^\+?[0-9 ()-]{7,24}$/.test(phone)) return res.status(400).json({ error: 'Введи номер телефона в международном формате.' });

  let client;
  try {
    client = createTelegramClient('');
  } catch (error) {
    return res.status(503).json({ error: safeError(error) });
  }

  const pendingId = crypto.randomBytes(18).toString('hex');
  const pending = {
    id: pendingId,
    phone,
    client,
    stage: 'starting',
    info: null,
    error: null,
    events: new EventEmitter(),
    resolveInput: null,
    token: null,
    tokenExpiresAt: null,
    user: null,
    cookieIssued: false,
    createdAt: Date.now(),
  };
  pendingLogins.set(pendingId, pending);

  pending.startPromise = client.start({
    phoneNumber: async () => phone,
    phoneCode: async (_phoneNumber, info) => requestPendingInput(pending, 'code', info?.type || null),
    password: async () => requestPendingInput(pending, 'password'),
    emailAddress: async () => requestPendingInput(pending, 'email'),
    emailVerification: async (_email, info) => requestPendingInput(pending, 'email_code', info?.type || null),
    onError: (error) => { pending.lastError = safeError(error); },
  }).then(async () => {
    const me = await client.getMe();
    const encryptedSession = encryptSession(client.session.save());
    const user = registerTelegramUser(me, encryptedSession);
    const webSession = makeWebSession(user.id);
    rememberTelegramClient(user.id, client);
    pending.user = userView(user);
    pending.token = webSession.token;
    pending.tokenExpiresAt = webSession.expiresAt;
    pending.stage = 'complete';
    notifyPending(pending);
  }).catch((error) => {
    pending.error = safeError(error);
    pending.stage = 'error';
    notifyPending(pending);
    try { client.disconnect(); } catch { /* ignore */ }
  });

  try {
    await waitForStages(pending, ['code', 'password', 'email', 'email_code', 'complete', 'error'], 60000);
    if (pending.stage === 'error') return res.status(400).json({ error: pending.error || pending.lastError || 'Ошибка авторизации Telegram.' });
    if (pending.stage === 'complete') {
      setSessionCookie(res, pending.token, pending.tokenExpiresAt);
      pending.cookieIssued = true;
      return res.json({ status: 'complete', user: pending.user });
    }
    return res.json({ pendingId, status: pending.stage, info: pending.info });
  } catch (error) {
    return res.status(504).json({ error: safeError(error), pendingId });
  }
});

app.get('/api/auth/pending/:id', (req, res) => {
  const pending = pendingLogins.get(req.params.id);
  if (!pending || Date.now() - pending.createdAt > 10 * 60 * 1000) {
    pendingLogins.delete(req.params.id);
    return res.status(404).json({ error: 'Сессия входа не найдена. Начни заново.' });
  }
  if (pending.stage === 'complete' && pending.token && !pending.cookieIssued) {
    setSessionCookie(res, pending.token, pending.tokenExpiresAt);
    pending.cookieIssued = true;
    pending.token = null;
  }
  const payload = { status: pending.stage, info: pending.info };
  if (pending.stage === 'complete') payload.user = pending.user;
  if (pending.stage === 'error') payload.error = pending.error || pending.lastError || 'Ошибка авторизации.';
  res.json(payload);
});

app.post('/api/auth/pending/:id/submit', (req, res) => {
  const pending = pendingLogins.get(req.params.id);
  if (!pending) return res.status(404).json({ error: 'Сессия входа не найдена.' });
  if (!['code', 'password', 'email', 'email_code'].includes(pending.stage) || !pending.resolveInput) {
    return res.status(409).json({ error: 'Сейчас Telegram не ожидает ввод.' });
  }
  const value = String(req.body?.value || '').trim();
  if (!value || value.length > 256) return res.status(400).json({ error: 'Заполни поле.' });
  const previousStage = pending.stage;
  const resolver = pending.resolveInput;
  pending.stage = 'verifying';
  pending.resolveInput = null;
  resolver(value);
  res.json({ status: 'verifying', previousStage });
});

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  db.prepare('DELETE FROM web_sessions WHERE token_hash = ?').run(hashToken(req.cookies.qnok_session));
  res.clearCookie('qnok_session', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => res.json({ user: userView(req.user) }));

app.get('/api/wallet', requireAuth, (req, res) => {
  const wallet = db.prepare('SELECT balance FROM wallets WHERE user_id = ?').get(req.user.id);
  const ledger = db.prepare(`SELECT id, amount, balance_after AS balanceAfter, type, description, created_at AS createdAt
                            FROM wallet_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 20`).all(req.user.id);
  res.json({ balance: Number(wallet?.balance || 0), currency: 'QN', ledger });
});

app.get('/api/telegram/dialogs', requireAuth, async (req, res) => {
  try {
    const client = await getTelegramClient(req.user.id);
    const dialogs = await client.getDialogs({ limit: 100 });
    res.json({ dialogs: dialogs.map(mapDialog) });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.get('/api/telegram/chats/:id/messages', requireAuth, async (req, res) => {
  try {
    const client = await getTelegramClient(req.user.id);
    const dialogs = await client.getDialogs({ limit: 200 });
    const peer = getTelegramPeerFromDialogs(dialogs, req.params.id);
    if (!peer) return res.status(404).json({ error: 'Чат не найден в последних диалогах Telegram.' });
    const messages = await client.getMessages(peer, { limit: 80 });
    res.json({ messages: messages.map(mapMessage).reverse() });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.post('/api/telegram/chats/:id/messages', requireAuth, async (req, res) => {
  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Сообщение пустое.' });
  if (message.length > 4096) return res.status(400).json({ error: 'Сообщение длиннее лимита Telegram.' });
  try {
    const client = await getTelegramClient(req.user.id);
    const dialogs = await client.getDialogs({ limit: 200 });
    const peer = getTelegramPeerFromDialogs(dialogs, req.params.id);
    if (!peer) return res.status(404).json({ error: 'Чат не найден в последних диалогах Telegram.' });
    const sent = await client.sendMessage(peer, { message });
    res.json({ message: mapMessage(sent) });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.post('/api/telegram/chats/:id/media', requireAuth, mediaUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Выбери файл для отправки.' });
  const caption = String(req.body?.caption || '').trim().slice(0, 1024);
  try {
    const client = await getTelegramClient(req.user.id);
    const dialogs = await client.getDialogs({ limit: 200 });
    const peer = getTelegramPeerFromDialogs(dialogs, req.params.id);
    if (!peer) return res.status(404).json({ error: 'Чат не найден в последних диалогах Telegram.' });
    const file = Buffer.from(req.file.buffer);
    file.name = req.file.originalname || 'file.bin';
    const sent = await client.sendFile(peer, { file, caption });
    res.json({ message: mapMessage(sent), fileName: file.name, size: req.file.size });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

function starGiftTitle(gift, id, stars) {
  const attributes = gift?.sticker?.attributes || [];
  const stickerAttribute = attributes.find((attribute) => attribute?.alt || attribute?.className === 'DocumentAttributeSticker');
  const alt = String(stickerAttribute?.alt || '').trim();
  if (alt && alt.length < 60 && !/^\p{Extended_Pictographic}+$/u.test(alt)) return alt;
  return `${alt ? `${alt} ` : ''}Telegram Gift · ${stars} Stars`;
}

async function cacheGiftStickerAssets(client, gifts) {
  const stickerDir = path.join(process.env.QNOK_DATA_DIR || path.join(rootDir, '.data'), 'gift-stickers');
  await fs.mkdir(stickerDir, { recursive: true, mode: 0o700 });
  // Cache small raster stickers, TGS animations and WebM video stickers for the UI.
  for (const gift of gifts.slice(0, 80)) {
    const document = gift.sticker;
    if (!document?.id) continue;
    const mime = String(document.mimeType || '').toLowerCase();
    const extension = mime === 'image/webp' ? '.webp'
      : mime === 'image/png' ? '.png'
        : mime === 'image/jpeg' ? '.jpg'
          : mime === 'application/x-tgsticker' ? '.tgs'
            : mime === 'video/webm' ? '.webm' : null;
    if (!extension) continue;
    const filename = `${String(gift.id).replace(/[^0-9]/g, '')}${extension}`;
    const fullPath = path.join(stickerDir, filename);
    try {
      const existing = await fs.stat(fullPath).catch(() => null);
      if (!existing) {
        const media = new Api.MessageMediaDocument({ document });
        const bytes = await client.downloadMedia(media, {});
        if (!bytes || !Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > 4_000_000) continue;
        await fs.writeFile(fullPath, bytes, { mode: 0o600 });
      }
      gift._qnokAssetUrl = `/gift-stickers/${filename}`;
    } catch (error) {
      console.warn(`Could not cache Telegram Gift sticker ${gift.id}:`, safeError(error));
    }
  }
}

function syncGiftRows(gifts) {
  const upsert = db.prepare(`
    INSERT INTO gift_catalog (
      telegram_gift_id, title, description, model_name, stars, qn_price, limited,
      sold_out, availability_remains, availability_total, sticker_document_id, asset_url, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_gift_id) DO UPDATE SET
      title = excluded.title,
      description = excluded.description,
      model_name = excluded.model_name,
      stars = excluded.stars,
      qn_price = excluded.qn_price,
      limited = excluded.limited,
      sold_out = excluded.sold_out,
      availability_remains = excluded.availability_remains,
      availability_total = excluded.availability_total,
      sticker_document_id = excluded.sticker_document_id,
      asset_url = COALESCE(excluded.asset_url, gift_catalog.asset_url),
      synced_at = CURRENT_TIMESTAMP
  `);

  const transaction = db.transaction((items) => {
    for (const gift of items) {
      const id = String(gift.id ?? gift.giftId ?? '');
      if (!id) continue;
      const stars = Math.max(0, Number(gift.stars ?? 0));
      const qnPrice = Math.max(1, Math.round(stars * QN_PER_STAR));
      const title = starGiftTitle(gift, id, stars);
      const limited = Boolean(gift.limited);
      const soldOut = Boolean(gift.soldOut || gift.sold_out);
      const remains = gift.availabilityRemains ?? gift.availability_remains ?? null;
      const total = gift.availabilityTotal ?? gift.availability_total ?? null;
      const docId = gift.sticker?.id == null ? null : String(gift.sticker.id);
      const assetUrl = gift._qnokAssetUrl || null;
      const details = [
        `Модель из каталога Telegram Gifts.`,
        `Базовая стоимость Telegram: ${stars} Stars.`,
        `Внутренняя цена QNOK: ${qnPrice} QN.`,
        limited ? 'Ограниченный выпуск.' : 'Без отметки об ограниченном выпуске.',
        soldOut ? 'По данным Telegram подарок распродан.' : 'По данным Telegram подарок не отмечен как распроданный.',
        remains != null ? `Осталось в выпуске: ${remains}.` : '',
        total != null ? `Всего в выпуске: ${total}.` : '',
      ].filter(Boolean).join(' ');
      upsert.run(id, title, details, title, stars, qnPrice, limited ? 1 : 0, soldOut ? 1 : 0,
        remains == null ? null : Number(remains), total == null ? null : Number(total), docId, assetUrl);
    }
  });
  transaction(gifts);
}

function giftRows() {
  return db.prepare(`SELECT telegram_gift_id AS id, title, description, model_name AS modelName,
                            stars, qn_price AS qnPrice, limited, sold_out AS soldOut,
                            availability_remains AS availabilityRemains,
                            availability_total AS availabilityTotal, sticker_document_id AS stickerDocumentId,
                            asset_url AS assetUrl
                     FROM gift_catalog ORDER BY limited DESC, stars ASC, title ASC`).all();
}

app.get('/api/gifts', requireAuth, async (req, res) => {
  try {
    let rows = giftRows();
    if (!rows.length) {
      const client = await getTelegramClient(req.user.id);
      const response = await client.api.payments.getStarGifts({ hash: 0 });
      const gifts = response.gifts || [];
      await cacheGiftStickerAssets(client, gifts);
      syncGiftRows(gifts);
      rows = giftRows();
    }
    res.json({ gifts: rows, qnPerStar: QN_PER_STAR, source: 'Telegram MTProto payments.getStarGifts' });
  } catch (error) {
    res.status(502).json({ error: safeError(error), gifts: giftRows() });
  }
});

app.post('/api/gifts/sync', requireAuth, async (req, res) => {
  try {
    const client = await getTelegramClient(req.user.id);
    const response = await client.api.payments.getStarGifts({ hash: 0 });
    const gifts = response.gifts || [];
    await cacheGiftStickerAssets(client, gifts);
    syncGiftRows(gifts);
    res.json({ ok: true, synced: gifts.length, gifts: giftRows(), qnPerStar: QN_PER_STAR });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.get('/api/gifts/collection', requireAuth, (req, res) => {
  const gifts = db.prepare(`
    SELECT ug.id, ug.message, ug.is_new AS isNew, ug.created_at AS createdAt,
           gc.telegram_gift_id AS giftId, gc.title, gc.description, gc.qn_price AS qnPrice,
           gc.stars, gc.limited, gc.asset_url AS assetUrl,
           sender.username AS senderUsername, sender.first_name AS senderFirstName,
           sender.last_name AS senderLastName
    FROM user_gifts ug
    JOIN gift_catalog gc ON gc.telegram_gift_id = ug.telegram_gift_id
    LEFT JOIN users sender ON sender.id = ug.sender_user_id
    WHERE ug.owner_user_id = ?
    ORDER BY ug.id DESC LIMIT 200
  `).all(req.user.id);
  res.json({ gifts });
});

app.get('/api/gifts/history', requireAuth, (req, res) => {
  const gifts = db.prepare(`
    SELECT ug.id, ug.message, ug.created_at AS createdAt,
           gc.telegram_gift_id AS giftId, gc.title, gc.description,
           gc.qn_price AS qnPrice, gc.stars, gc.limited, gc.asset_url AS assetUrl,
           recipient.username AS recipientUsername, recipient.first_name AS recipientFirstName,
           recipient.last_name AS recipientLastName
    FROM user_gifts ug
    JOIN gift_catalog gc ON gc.telegram_gift_id = ug.telegram_gift_id
    JOIN users recipient ON recipient.id = ug.owner_user_id
    WHERE ug.sender_user_id = ?
    ORDER BY ug.id DESC LIMIT 200
  `).all(req.user.id);
  res.json({ gifts });
});

app.post('/api/gifts/collection/:id/viewed', requireAuth, (req, res) => {
  db.prepare('UPDATE user_gifts SET is_new = 0 WHERE id = ? AND owner_user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

app.post('/api/gifts/send', requireAuth, async (req, res) => {
  const giftId = String(req.body?.giftId || '');
  const recipientInput = String(req.body?.recipient || '').trim().replace(/^@/, '');
  const message = String(req.body?.message || '').trim().slice(0, 180);
  if (!giftId) return res.status(400).json({ error: 'Выбери подарок.' });
  if (!/^[a-zA-Z0-9_]{5,32}$/.test(recipientInput)) {
    return res.status(400).json({ error: 'Введи Telegram username получателя (не менее 5 символов). Для приватного подарка получатель должен иметь username.' });
  }

  const gift = db.prepare('SELECT * FROM gift_catalog WHERE telegram_gift_id = ?').get(giftId);
  if (!gift) return res.status(404).json({ error: 'Подарок не найден. Обнови каталог Telegram.' });
  if (gift.sold_out) return res.status(409).json({ error: 'Telegram пометил этот тип подарка как распроданный.' });

  try {
    const client = await getTelegramClient(req.user.id);
    const recipientEntity = await client.getEntity(`@${recipientInput}`);
    if (!recipientEntity?.id) return res.status(404).json({ error: 'Telegram не нашёл такого пользователя.' });
    const recipientKind = recipientEntity.className || recipientEntity._ || '';
    if (recipientKind && !String(recipientKind).toLowerCase().includes('user')) {
      return res.status(400).json({ error: 'QNOK Gifts можно отправлять только пользователям Telegram, не каналам и группам.' });
    }
    const recipientTelegramId = String(recipientEntity.id);
    if (recipientTelegramId === String(req.user.telegram_user_id)) {
      return res.status(400).json({ error: 'Нельзя отправить подарок самому себе.' });
    }

    const recipientFirstName = recipientEntity.firstName || null;
    const recipientLastName = recipientEntity.lastName || null;
    const recipientUsername = recipientEntity.username || recipientInput;
    const sender = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);

    const transact = db.transaction(() => {
      const wallet = db.prepare('SELECT balance FROM wallets WHERE user_id = ?').get(req.user.id);
      const balance = Number(wallet?.balance || 0);
      if (balance < gift.qn_price) throw new Error('Недостаточно QN на балансе.');

      db.prepare(`INSERT INTO users (telegram_user_id, username, first_name, last_name)
                  VALUES (?, ?, ?, ?)
                  ON CONFLICT(telegram_user_id) DO UPDATE SET
                    username = excluded.username,
                    first_name = COALESCE(excluded.first_name, users.first_name),
                    last_name = COALESCE(excluded.last_name, users.last_name),
                    updated_at = CURRENT_TIMESTAMP`)
        .run(recipientTelegramId, recipientUsername, recipientFirstName, recipientLastName);
      const recipient = db.prepare('SELECT id FROM users WHERE telegram_user_id = ?').get(recipientTelegramId);

      const newBalance = balance - Number(gift.qn_price);
      db.prepare('UPDATE wallets SET balance = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?')
        .run(newBalance, req.user.id);
      const ledger = db.prepare(`INSERT INTO wallet_ledger
        (user_id, amount, balance_after, type, description, reference_id)
        VALUES (?, ?, ?, 'gift_sent', ?, ?)`)
        .run(req.user.id, -Number(gift.qn_price), newBalance, `Подарок ${gift.title} для @${recipientUsername}`, giftId);
      const insert = db.prepare(`INSERT INTO user_gifts
        (owner_user_id, telegram_gift_id, sender_user_id, message)
        VALUES (?, ?, ?, ?)`)
        .run(recipient.id, giftId, req.user.id, message || null);
      return { recipientId: recipient.id, inventoryId: insert.lastInsertRowid, balance: newBalance, ledgerId: ledger.lastInsertRowid };
    });

    const result = transact();
    let telegramNoticeSent = false;
    try {
      const greeting = message ? `\nСообщение: ${message}` : '';
      await client.sendMessage(recipientEntity, {
        message: `🎁 Вам отправили подарок «${gift.title}» в QNOK. Стоимость: ${gift.qn_price} QN.${greeting}\nОткройте QNOK, чтобы посмотреть подарок.`,
      });
      telegramNoticeSent = true;
      db.prepare('UPDATE user_gifts SET notice_sent = 1 WHERE id = ?').run(result.inventoryId);
    } catch (noticeError) {
      console.warn('QNOK gift created, but Telegram notice failed:', safeError(noticeError));
    }

    res.json({
      ok: true,
      balance: result.balance,
      gift: { id: gift.telegram_gift_id, title: gift.title, qnPrice: gift.qn_price },
      recipient: { username: recipientUsername, firstName: recipientFirstName },
      telegramNoticeSent,
    });
  } catch (error) {
    res.status(400).json({ error: safeError(error) });
  }
});

app.get('/api/wallet/ledger', requireAuth, (req, res) => {
  const ledger = db.prepare(`SELECT id, amount, balance_after AS balanceAfter, type, description,
                                    reference_id AS referenceId, created_at AS createdAt
                             FROM wallet_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 100`).all(req.user.id);
  res.json({ ledger });
});

app.get('/api', (_req, res) => res.json({ service: 'QNOK Messenger API', ok: true }));

const distDir = path.join(rootDir, 'dist');
app.use('/gift-stickers', express.static(path.join(process.env.QNOK_DATA_DIR || path.join(rootDir, '.data'), 'gift-stickers'), { maxAge: '7d', immutable: true }));
app.use(express.static(distDir));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(distDir, 'index.html'), (error) => {
    if (error) res.status(404).send('QNOK frontend is not built yet. Run npm run build.');
  });
});

app.use((error, _req, res, _next) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Файл превышает лимит QNOK в 25 МБ.' });
  console.error(error);
  res.status(500).json({ error: 'Внутренняя ошибка QNOK.' });
});

cleanupExpiredSessions();
setInterval(cleanupExpiredSessions, 60 * 60 * 1000).unref();
setInterval(() => {
  for (const [id, pending] of pendingLogins) {
    if (Date.now() - pending.createdAt > 10 * 60 * 1000) {
      if (pending.resolveInput) pending.resolveInput('');
      pendingLogins.delete(id);
    }
  }
}, 60 * 1000).unref();

app.listen(port, '127.0.0.1', () => {
  console.log(`QNOK API is running at http://127.0.0.1:${port}`);
  if (process.env.NODE_ENV !== 'production') console.log('Vite dev server: http://127.0.0.1:5173');
});
