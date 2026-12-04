import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import lottie from 'lottie-web';
import { ungzip } from 'pako';
import {
  ArrowDownLeft, ArrowLeft, ArrowUpRight, BadgeCheck, Bell, Check, CheckCheck,
  ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Clock3, Coins, Gift,
  Image as ImageIcon, LoaderCircle, LogOut, MessageCircle, MoreHorizontal,
  Paperclip, Plus, RefreshCw, Search, Send, Settings2, ShieldCheck, Sparkles,
  Star, Store, UserRound, Wallet, X, Zap,
} from 'lucide-react';

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

const money = (value) => new Intl.NumberFormat('ru-RU').format(Number(value || 0));
const prettyDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
};
const fullDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
};

function Avatar({ name = 'QN', size = 'normal', online = false, className = '' }) {
  const letters = String(name).trim().split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'QN';
  return <div className={`avatar avatar-${size} ${className}`}><span>{letters}</span>{online && <i />}</div>;
}

function Toast({ toast, onClose }) {
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(onClose, 3400);
    return () => window.clearTimeout(timer);
  }, [toast, onClose]);
  if (!toast) return null;
  return <div className={`toast ${toast.type || 'success'}`}><span className="toast-mark">{toast.type === 'error' ? '!' : '✓'}</span><span>{toast.text}</span><button onClick={onClose}><X size={15}/></button></div>;
}

function LoginScreen({ onLogin, showToast }) {
  const [phone, setPhone] = useState('');
  const [pendingId, setPendingId] = useState(null);
  const [stage, setStage] = useState('phone');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const acceptStatus = useCallback((data) => {
    if (data.status === 'complete') {
      setBusy(false);
      onLogin(data.user);
      return true;
    }
    if (['code', 'password', 'email', 'email_code'].includes(data.status)) {
      setStage(data.status);
      setInfo(data.info || '');
      setBusy(false);
      setError('');
      return true;
    }
    if (data.status === 'error') {
      setBusy(false);
      setError(data.error || 'Не удалось войти в Telegram.');
      return true;
    }
    return false;
  }, [onLogin]);

  useEffect(() => {
    if (!pendingId) return undefined;
    const timer = window.setInterval(async () => {
      try {
        const data = await api(`/api/auth/pending/${pendingId}`);
        acceptStatus(data);
        if (data.status === 'complete' || data.status === 'error') {
          window.clearInterval(timer);
        }
      } catch (pollError) {
        setError(pollError.message);
        setBusy(false);
        window.clearInterval(timer);
      }
    }, 850);
    return () => window.clearInterval(timer);
  }, [pendingId, acceptStatus]);

  const startLogin = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const data = await api('/api/auth/start', { method: 'POST', body: JSON.stringify({ phone }) });
      if (data.pendingId) setPendingId(data.pendingId);
      acceptStatus(data);
    } catch (requestError) {
      setError(requestError.message); setBusy(false);
    }
  };

  const submitCode = async (event) => {
    event.preventDefault();
    if (!pendingId) return;
    setBusy(true); setError('');
    try {
      await api(`/api/auth/pending/${pendingId}/submit`, { method: 'POST', body: JSON.stringify({ value }) });
      setValue('');
      setStage('verifying');
    } catch (requestError) {
      setError(requestError.message); setBusy(false);
    }
  };

  const title = stage === 'phone' ? 'Войти в QNOK' : stage === 'password' ? 'Пароль Telegram' : stage === 'email' ? 'Почта Telegram' : stage === 'email_code' ? 'Код из почты' : stage === 'verifying' ? 'Проверяем вход' : 'Код подтверждения';
  const subtitle = stage === 'phone'
    ? 'Используй свой Telegram-аккаунт. QNOK подключается напрямую через MTProto.'
    : stage === 'password' ? 'Введи пароль двухэтапной проверки Telegram.'
      : stage === 'email' ? 'Telegram запросил адрес электронной почты для проверки.'
        : stage === 'email_code' ? 'Введи код, который Telegram отправил на почту.'
          : stage === 'verifying' ? 'Telegram проверяет данные. Это может занять несколько секунд.'
            : `Мы отправили код подтверждения в Telegram${info === 'app' ? ' на одно из твоих устройств' : ''}.`;

  return (
    <main className="login-screen">
      <div className="login-orb orb-one"/><div className="login-orb orb-two"/>
      <div className="login-top"><div className="brand-mark">Q</div><span>QNOK</span><em>MESSENGER</em></div>
      <section className="login-card">
        <div className="login-card-top"><div className="login-icon"><MessageCircle size={23}/></div><div className="live-dot"><i/> SECURE MTProto CONNECTION</div></div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        {stage === 'phone' ? (
          <form onSubmit={startLogin} className="login-form">
            <label htmlFor="phone">Номер телефона</label>
            <div className="login-input"><span>+</span><input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="31 6 12345678" autoComplete="tel" required /></div>
            <button className="primary-button full" disabled={busy || phone.trim().length < 7}>{busy ? <><LoaderCircle className="spin" size={17}/> Подключаемся…</> : <>Продолжить <ChevronRight size={17}/></>}</button>
          </form>
        ) : stage === 'verifying' ? (
          <div className="verifying"><LoaderCircle className="spin" size={25}/><span>Ожидание ответа Telegram</span></div>
        ) : (
          <form onSubmit={submitCode} className="login-form">
            <label htmlFor="auth-value">{stage === 'password' ? 'Пароль 2FA' : stage === 'email' ? 'Адрес почты' : stage === 'email_code' ? 'Код из почты' : 'Код Telegram'}</label>
            <div className="login-input"><input id="auth-value" type={stage === 'password' ? 'password' : 'text'} value={value} onChange={(e) => setValue(e.target.value)} placeholder={stage === 'password' ? 'Пароль' : stage === 'email' ? 'name@example.com' : 'Введите код'} autoFocus required /></div>
            <button className="primary-button full" disabled={busy || !value.trim()}>{busy ? <><LoaderCircle className="spin" size={17}/> Проверяем…</> : <>Подтвердить <ChevronRight size={17}/></>}</button>
            <button type="button" className="text-button" onClick={() => { setPendingId(null); setStage('phone'); setValue(''); setError(''); }}>Изменить номер</button>
          </form>
        )}
        {error && <div className="form-error"><ShieldCheck size={16}/>{error}</div>}
        <div className="login-foot"><ShieldCheck size={15}/><span>Код и пароль обрабатываются сервером QNOK. Сессия Telegram хранится в зашифрованном виде.</span></div>
      </section>
      <div className="login-bottom">QNOK <span>•</span> YOUR CHATS, YOUR SPACE</div>
    </main>
  );
}

function TgsSticker({ src, fallback = '🎁' }) {
  const containerRef = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let animation;
    let cancelled = false;
    setFailed(false);
    const controller = new AbortController();
    const load = async () => {
      const response = await fetch(src, { signal: controller.signal });
      if (!response.ok) throw new Error('Sticker asset unavailable');
      const compressed = new Uint8Array(await response.arrayBuffer());
      const json = JSON.parse(ungzip(compressed, { to: 'string' }));
      if (cancelled || !containerRef.current) return;
      animation = lottie.loadAnimation({ container: containerRef.current, renderer: 'svg', loop: true, autoplay: true, animationData: json });
    };
    load().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; controller.abort(); animation?.destroy(); };
  }, [src]);
  return failed ? <div className="gift-art-box"><span>{fallback}</span></div> : <div className="gift-tgs-model" ref={containerRef}/>;
}

function GiftArt({ gift, large = false, index = 0 }) {
  const palettes = ['violet', 'gold', 'blue', 'rose', 'mint', 'orange'];
  const palette = palettes[(Number(index) + String(gift?.id || '').length) % palettes.length];
  const emoji = /rose|heart|love|серд/i.test(gift?.title || '') ? '💗'
    : /star|звезд/i.test(gift?.title || '') ? '⭐'
      : /crown|корон/i.test(gift?.title || '') ? '👑'
        : /diamond|алмаз|gem/i.test(gift?.title || '') ? '💎'
          : /cake|торт|birthday/i.test(gift?.title || '') ? '🎂'
            : /trophy|куб/i.test(gift?.title || '') ? '🏆' : '🎁';
  const assetUrl = gift?.assetUrl || '';
  const isTgs = assetUrl.endsWith('.tgs');
  const isWebm = assetUrl.endsWith('.webm');
  return (
    <div className={`gift-art gift-${palette} ${large ? 'gift-art-large' : ''}`}>
      <div className="gift-art-halo"/><div className="gift-art-orbit orbit-a"/><div className="gift-art-orbit orbit-b"/>
      {assetUrl ? (isTgs ? <TgsSticker src={assetUrl} fallback={emoji}/> : isWebm ? <video className="gift-art-source" src={assetUrl} autoPlay loop muted playsInline/> : <img className="gift-art-source" src={assetUrl} alt={gift.title || 'Telegram gift model'} loading="lazy"/>) : <div className="gift-art-box"><span>{emoji}</span></div>}
      <div className="gift-art-spark spark-a">✦</div><div className="gift-art-spark spark-b">·</div><div className="gift-art-spark spark-c">✧</div>
    </div>
  );
}

function GiftStore({ balance, onBalanceChange, selectedChat, onClose, showToast }) {
  const [tab, setTab] = useState('store');
  const [gifts, setGifts] = useState([]);
  const [collection, setCollection] = useState([]);
  const [history, setHistory] = useState([]);
  const [selectedGift, setSelectedGift] = useState(null);
  const [recipient, setRecipient] = useState(selectedChat?.username || '');
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const loadCatalog = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const data = await api('/api/gifts');
      setGifts(data.gifts || []);
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, []);
  const loadCollection = useCallback(async () => {
    try {
      const data = await api('/api/gifts/collection');
      setCollection(data.gifts || []);
    } catch (loadError) { setError(loadError.message); }
  }, []);
  const loadHistory = useCallback(async () => {
    try {
      const data = await api('/api/gifts/history');
      setHistory(data.gifts || []);
    } catch (loadError) { setError(loadError.message); }
  }, []);
  useEffect(() => { loadCatalog(); loadCollection(); loadHistory(); }, [loadCatalog, loadCollection, loadHistory]);

  const syncCatalog = async () => {
    setSyncing(true); setError('');
    try {
      const data = await api('/api/gifts/sync', { method: 'POST', body: '{}' });
      setGifts(data.gifts || []);
      showToast(`Каталог Telegram обновлён: ${data.synced} подарков.`);
    } catch (syncError) { setError(syncError.message); }
    finally { setSyncing(false); }
  };

  const sendGift = async (event) => {
    event.preventDefault();
    if (!selectedGift) return;
    setSending(true); setError('');
    try {
      const data = await api('/api/gifts/send', { method: 'POST', body: JSON.stringify({ giftId: selectedGift.id, recipient, message }) });
      onBalanceChange(data.balance);
      showToast(data.telegramNoticeSent ? `Подарок отправлен за ${money(data.gift.qnPrice)} QN.` : `Подарок сохранён в QNOK за ${money(data.gift.qnPrice)} QN. Уведомление Telegram не отправилось.`);
      setSelectedGift(null); setMessage('');
      await loadCollection();
    } catch (sendError) { setError(sendError.message); }
    finally { setSending(false); }
  };

  const filtered = useMemo(() => gifts.filter((gift) => `${gift.title} ${gift.description}`.toLowerCase().includes(query.toLowerCase())), [gifts, query]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !selectedGift) onClose(); }}>
      <section className="gift-store-modal">
        <header className="gift-store-header">
          <div className="gift-store-brand"><div className="gift-store-icon"><Gift size={20}/></div><div><h2>QNOK Gifts</h2><p>Подарки, которые говорят за тебя</p></div></div>
          <div className="gift-header-actions"><div className="wallet-pill"><Coins size={15}/><b>{money(balance)} QN</b></div><button className="icon-button" onClick={onClose}><X size={19}/></button></div>
        </header>
        <div className="gift-tabs">
          <button className={tab === 'store' ? 'active' : ''} onClick={() => { setTab('store'); setSelectedGift(null); }}><Store size={16}/> Магазин</button>
          <button className={tab === 'collection' ? 'active' : ''} onClick={() => { setTab('collection'); setSelectedGift(null); loadCollection(); }}><Gift size={16}/> Коллекция <span className="tab-count">{collection.length}</span></button>
          <button className={tab === 'history' ? 'active' : ''} onClick={() => { setTab('history'); setSelectedGift(null); loadHistory(); }}><Clock3 size={16}/> История</button>
          <div className="gift-tabs-spacer"/>
          {tab === 'store' && <button className="sync-button" onClick={syncCatalog} disabled={syncing}><RefreshCw size={14} className={syncing ? 'spin' : ''}/>{syncing ? 'Синхронизация' : 'Обновить Telegram'}</button>}
        </div>
        {error && <div className="inline-error">{error}</div>}
        {tab === 'store' && !selectedGift && <>
          <div className="gift-store-hero">
            <div className="gift-hero-copy"><span className="eyebrow"><Sparkles size={13}/> THE GIFT COLLECTION</span><h3>Подарки с характером.</h3><p>Каталог синхронизируется с Telegram. Покупка и отправка внутри QNOK проходят за QN.</p><div className="gift-hero-note"><span className="tiny-dot"/> <span>Внутренняя валюта QNOK</span></div></div>
            <div className="gift-hero-art"><div className="hero-glow"/><GiftArt gift={{ title: 'Star Gift' }} large index={3}/></div>
          </div>
          <div className="gift-toolbar"><div><h3>Все подарки</h3><span>{gifts.length} моделей из каталога Telegram</span></div><div className="gift-search"><Search size={15}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти подарок"/></div></div>
          {loading ? <div className="store-state"><LoaderCircle className="spin" size={25}/><span>Загружаем подарки Telegram…</span></div> : filtered.length ? <div className="gift-grid">{filtered.map((gift, index) => <button key={gift.id} className="gift-card" onClick={() => { setSelectedGift(gift); setRecipient(selectedChat?.username || ''); }}>
            <div className="gift-card-art"><GiftArt gift={gift} index={index}/>{gift.limited ? <span className="limited-badge">LIMITED</span> : null}</div>
            <div className="gift-card-body"><div className="gift-card-name">{gift.title}</div><div className="gift-card-meta"><span>{gift.stars} Stars <i>·</i> {gift.soldOut ? 'Распродан в Telegram' : 'Telegram model'}</span><b>{money(gift.qnPrice)} QN</b></div></div>
          </button>)}</div> : <div className="store-state"><Gift size={24}/><span>Подарки не найдены. Проверь подключение Telegram и обнови каталог.</span><button className="secondary-button" onClick={syncCatalog}>Синхронизировать</button></div>}
        </>}
        {tab === 'store' && selectedGift && <div className="gift-detail-view">
          <button className="back-link" onClick={() => setSelectedGift(null)}><ArrowLeft size={16}/> Назад к каталогу</button>
          <div className="gift-detail-layout"><div className="gift-detail-showcase"><div className="detail-glow"/><GiftArt gift={selectedGift} large index={4}/><div className="detail-model-label">TELEGRAM GIFT MODEL · #{selectedGift.id}</div></div>
            <form className="gift-purchase" onSubmit={sendGift}>
              <div className="eyebrow"><Sparkles size={13}/> ПОДАРОК ИЗ TELEGRAM</div>
              <h3>{selectedGift.title}</h3>
              <p>{selectedGift.description}</p>
              <div className="purchase-price"><div><span>Цена QNOK</span><b>{money(selectedGift.qnPrice)} <small>QN</small></b></div><div><span>Оригинал Telegram</span><b>{money(selectedGift.stars)} <small>Stars</small></b></div></div>
              {selectedGift.soldOut && <div className="soldout-note">Telegram отмечает эту модель как распроданную. Отправка отключена.</div>}
              <label className="field-label">Получатель Telegram</label>
              <div className="purchase-input"><span>@</span><input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="username" required/></div>
              <label className="field-label">Сообщение <span>необязательно</span></label>
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} maxLength={180} placeholder="Добавь несколько слов…" rows={3}/>
              <div className="purchase-bottom"><span>Баланс после покупки: <b>{money(balance - selectedGift.qnPrice)} QN</b></span><button className="primary-button" disabled={sending || selectedGift.soldOut || balance < selectedGift.qnPrice || !recipient.trim()}>{sending ? <LoaderCircle className="spin" size={16}/> : <Send size={16}/>} Отправить за {money(selectedGift.qnPrice)} QN</button></div>
              {balance < selectedGift.qnPrice && <div className="form-hint">Недостаточно QN. Пополнение баланса не подключено в этой сборке.</div>}
            </form>
          </div>
        </div>}
        {tab !== 'store' && <div className="collection-view"><div className="collection-heading"><div><h3>{tab === 'collection' ? 'Моя коллекция' : 'История отправок'}</h3><p>{tab === 'collection' ? (collection.length ? `${collection.length} подарков в коллекции` : 'Подарки, которые тебе отправили, появятся здесь.') : (history.length ? `${history.length} отправленных подарков` : 'Здесь появятся подарки, которые ты отправишь.')}</p></div><div className="collection-count"><Gift size={17}/>{tab === 'collection' ? collection.length : history.length}</div></div>
          {(tab === 'collection' ? collection : history).length ? <div className="collection-grid">{(tab === 'collection' ? collection : history).map((item, index) => <article className={`collection-card ${item.isNew ? 'is-new' : ''}`} key={item.id} onClick={async () => { if (tab === 'collection' && item.isNew) { try { await api(`/api/gifts/collection/${item.id}/viewed`, { method: 'POST', body: '{}' }); setCollection((current) => current.map((gift) => gift.id === item.id ? { ...gift, isNew: 0 } : gift)); } catch { /* keep the item visible */ } } }}><GiftArt gift={item} index={index}/><div className="collection-copy"><div className="collection-gift-name">{item.title}</div><span>{tab === 'collection' ? (item.senderUsername ? `От @${item.senderUsername}` : `От ${item.senderFirstName || 'пользователя QNOK'}`) : (item.recipientUsername ? `Кому @${item.recipientUsername}` : `Получатель ${item.recipientFirstName || 'QNOK'}`)}</span>{item.message && <p>“{item.message}”</p>}<small>{fullDate(item.createdAt)}</small></div>{tab === 'collection' && item.isNew ? <span className="new-gift-badge">NEW</span> : null}</article>)}</div> : <div className="empty-collection"><div><Gift size={30}/></div><h4>Пока пусто</h4><p>{tab === 'collection' ? 'Здесь появятся подарки, которые отправят тебе другие пользователи QNOK.' : 'Здесь появятся подарки, которые ты отправишь другим пользователям.'}</p></div>}
        </div>}
        <footer className="gift-store-footer"><span><ShieldCheck size={14}/> Покупки учитываются во внутреннем балансе QNOK</span><span>CATALOG SOURCE: TELEGRAM MTProto</span></footer>
      </section>
    </div>
  );
}

function ChatListItem({ dialog, active, onClick }) {
  return <button className={`chat-list-item ${active ? 'selected' : ''}`} onClick={onClick}>
    <Avatar name={dialog.title} online={false}/>
    <div className="chat-list-copy"><div className="chat-list-line"><strong>{dialog.title}</strong><time>{prettyDate(dialog.lastMessageDate)}</time></div><div className="chat-list-line last"><span>{dialog.lastMessageOut ? 'Вы: ' : ''}{dialog.lastMessage || (dialog.kind === 'channel' ? 'Канал' : 'Нет сообщений')}</span>{dialog.unreadCount > 0 && <b>{dialog.unreadCount > 99 ? '99+' : dialog.unreadCount}</b>}</div></div>
  </button>;
}

function ChatPane({ chat, messages, loading, onSend, onSendFile, onOpenGifts, sendBusy, onRefresh }) {
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState(null);
  const fileInputRef = useRef(null);
  const scrollRef = useRef(null);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, chat?.id]);
  if (!chat) return <div className="chat-empty"><div className="empty-brand"><div className="brand-mark big">Q</div><div className="empty-ring ring-one"/><div className="empty-ring ring-two"/></div><h2>Твоя связь. Твоё пространство.</h2><p>Выбери диалог слева, чтобы продолжить общение через Telegram.</p><div className="empty-status"><span/> TELEGRAM MTProto CONNECTED</div></div>;

  const submit = async (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value && !attachment) return;
    if (attachment) {
      const file = attachment;
      setAttachment(null);
      setText('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      await onSendFile(file, value);
      return;
    }
    setText('');
    await onSend(value);
  };
  return <div className="chat-pane">
    <header className="chat-header"><div className="chat-header-person"><Avatar name={chat.title} online/><div><strong>{chat.title}</strong><span>{chat.username ? `@${chat.username}` : chat.kind === 'channel' ? 'Канал Telegram' : chat.kind === 'group' ? 'Группа Telegram' : 'Telegram'}</span></div></div><div className="chat-header-actions"><button className="icon-button" title="Обновить сообщения" onClick={onRefresh}><RefreshCw size={17}/></button><button className="gift-header-button" onClick={onOpenGifts}><Gift size={17}/><span>Подарок</span></button><button className="icon-button" title="Ещё"><MoreHorizontal size={19}/></button></div></header>
    <div className="message-scroller" ref={scrollRef}>
      <div className="date-divider"><span>СООБЩЕНИЯ TELEGRAM</span></div>
      {loading ? <div className="store-state"><LoaderCircle className="spin" size={22}/><span>Загружаем историю…</span></div> : messages.length ? <div className="message-list">{messages.map((message) => <div key={message.id} className={`message-row ${message.out ? 'outgoing' : 'incoming'}`}><div className="message-bubble">{message.hasMedia && <div className="message-media"><ImageIcon size={17}/><span>{message.mediaType || 'Вложение Telegram'}</span></div>}{message.text && <div className="message-text">{message.text}</div>}<div className="message-meta"><time>{prettyDate(message.date)}</time>{message.out && <CheckCheck size={14}/>}</div></div></div>)}</div> : <div className="no-messages"><MessageCircle size={24}/><span>Сообщений пока нет. Напиши первым.</span></div>}
    </div>
    <form className="composer" onSubmit={submit}>
      {attachment && <div className="composer-attachment"><Paperclip size={13}/><span>{attachment.name}</span><button type="button" onClick={() => { setAttachment(null); if (fileInputRef.current) fileInputRef.current.value = ''; }}><X size={13}/></button></div>}
      <input ref={fileInputRef} className="hidden-file-input" type="file" onChange={(e) => setAttachment(e.target.files?.[0] || null)}/>
      <button type="button" className="composer-icon" title="Отправить файл" onClick={() => fileInputRef.current?.click()}><Paperclip size={19}/></button><textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Сообщение…" rows={1} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(e); } }}/><button type="button" className="composer-icon composer-gift" title="Отправить подарок QNOK" onClick={onOpenGifts}><Gift size={19}/></button><button type="submit" className="send-button" disabled={(!text.trim() && !attachment) || sendBusy}>{sendBusy ? <LoaderCircle className="spin" size={17}/> : <Send size={17}/>}</button></form>
  </div>;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [dialogs, setDialogs] = useState([]);
  const [selectedChat, setSelectedChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [dialogsLoading, setDialogsLoading] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [walletBalance, setWalletBalance] = useState(0);
  const [showGiftStore, setShowGiftStore] = useState(false);
  const [toast, setToast] = useState(null);
  const [mobileChat, setMobileChat] = useState(false);

  const showToast = useCallback((text, type = 'success') => setToast({ text, type }), []);
  const hideToast = useCallback(() => setToast(null), []);

  const loadMe = useCallback(async () => {
    try {
      const data = await api('/api/me');
      setUser(data.user);
      setWalletBalance(data.user.balance || 0);
    } catch { setUser(null); }
    finally { setChecking(false); }
  }, []);
  useEffect(() => { loadMe(); }, [loadMe]);

  const loadDialogs = useCallback(async () => {
    if (!user) return;
    setDialogsLoading(true);
    try {
      const data = await api('/api/telegram/dialogs');
      setDialogs(data.dialogs || []);
      setSelectedChat((current) => current ? (data.dialogs || []).find((d) => d.id === current.id) || current : null);
    } catch (error) { showToast(error.message, 'error'); }
    finally { setDialogsLoading(false); }
  }, [user, showToast]);

  const loadWallet = useCallback(async () => {
    if (!user) return;
    try { const data = await api('/api/wallet'); setWalletBalance(data.balance || 0); }
    catch (error) { showToast(error.message, 'error'); }
  }, [user, showToast]);

  useEffect(() => {
    if (!user) return;
    loadDialogs(); loadWallet();
  }, [user, loadDialogs, loadWallet]);

  const loadMessages = useCallback(async (chat, quiet = false) => {
    if (!chat || !user) return;
    if (!quiet) setMessagesLoading(true);
    try {
      const data = await api(`/api/telegram/chats/${encodeURIComponent(chat.id)}/messages`);
      setMessages(data.messages || []);
    } catch (error) { if (!quiet) showToast(error.message, 'error'); }
    finally { if (!quiet) setMessagesLoading(false); }
  }, [user, showToast]);

  useEffect(() => {
    if (!selectedChat || !user) { setMessages([]); return; }
    loadMessages(selectedChat);
    const timer = window.setInterval(() => loadMessages(selectedChat, true), 6500);
    return () => window.clearInterval(timer);
  }, [selectedChat, user, loadMessages]);

  const sendMessage = async (message) => {
    if (!selectedChat) return;
    setSendBusy(true);
    try {
      const data = await api(`/api/telegram/chats/${encodeURIComponent(selectedChat.id)}/messages`, { method: 'POST', body: JSON.stringify({ message }) });
      setMessages((current) => [...current, data.message]);
    } catch (error) { showToast(error.message, 'error'); }
    finally { setSendBusy(false); }
  };

  const sendMedia = async (file, caption) => {
    if (!selectedChat) return;
    setSendBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('caption', caption || '');
      const response = await fetch(`/api/telegram/chats/${encodeURIComponent(selectedChat.id)}/media`, { method: 'POST', credentials: 'same-origin', body: form });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setMessages((current) => [...current, data.message]);
      showToast(`Файл «${file.name}» отправлен в Telegram.`);
    } catch (error) { showToast(error.message, 'error'); }
    finally { setSendBusy(false); }
  };

  const logout = async () => {
    try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch { /* clear local view regardless */ }
    setUser(null); setDialogs([]); setMessages([]); setSelectedChat(null); setWalletBalance(0); setShowGiftStore(false);
  };

  const filteredDialogs = useMemo(() => dialogs.filter((dialog) => `${dialog.title} ${dialog.username || ''} ${dialog.lastMessage}`.toLowerCase().includes(search.toLowerCase())), [dialogs, search]);

  if (checking) return <div className="app-loading"><div className="brand-mark">Q</div><LoaderCircle className="spin" size={20}/><span>Запускаем QNOK…</span></div>;
  if (!user) return <><LoginScreen onLogin={(nextUser) => { setUser(nextUser); setWalletBalance(nextUser.balance || 0); }} showToast={showToast}/><Toast toast={toast} onClose={hideToast}/></>;

  const meName = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || 'QNOK User';
  return <main className="app-shell">
    <aside className={`sidebar ${mobileChat ? 'hide-mobile' : ''}`}>
      <div className="sidebar-top"><div className="brand-lockup"><div className="brand-mark">Q</div><div><strong>QNOK</strong><small>MESSENGER</small></div></div><button className="icon-button" title="Настройки"><Settings2 size={18}/></button></div>
      <button className="wallet-overview" onClick={() => setShowGiftStore(true)}><div className="wallet-icon"><Coins size={18}/></div><div className="wallet-copy"><span>ТВОЙ БАЛАНС</span><b>{money(walletBalance)} <i>QN</i></b></div><ChevronRight size={17}/></button>
      <div className="sidebar-section-label"><span>СООБЩЕНИЯ</span><button onClick={loadDialogs} title="Обновить список"><RefreshCw size={14} className={dialogsLoading ? 'spin' : ''}/></button></div>
      <div className="chat-search"><Search size={16}/><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск диалогов"/><kbd>⌘ K</kbd></div>
      <div className="chat-list">{dialogsLoading && !dialogs.length ? <div className="list-placeholder"><LoaderCircle className="spin" size={19}/>Загружаем Telegram…</div> : filteredDialogs.length ? filteredDialogs.map((dialog) => <ChatListItem key={dialog.id} dialog={dialog} active={selectedChat?.id === dialog.id} onClick={() => { setSelectedChat(dialog); setMobileChat(true); }}/>) : <div className="list-placeholder"><MessageCircle size={19}/>{search ? 'Ничего не найдено' : 'В Telegram пока нет диалогов'}</div>}</div>
      <div className="sidebar-bottom"><button className="sidebar-gifts-link" onClick={() => setShowGiftStore(true)}><div><Gift size={17}/></div><span><b>QNOK Gifts</b><small>Магазин и коллекция</small></span><ChevronRight size={16}/></button><div className="profile-row"><Avatar name={meName} size="small" online/><div className="profile-copy"><b>{meName}</b><span>{user.username ? `@${user.username}` : 'Telegram account'}</span></div><button className="icon-button logout-button" title="Выйти из QNOK" onClick={logout}><LogOut size={17}/></button></div></div>
    </aside>
    <section className={`main-panel ${mobileChat ? 'show-mobile' : ''}`}>
      <div className="mobile-back"><button className="icon-button" onClick={() => setMobileChat(false)}><ArrowLeft size={18}/></button><span>QNOK</span></div>
      <ChatPane chat={selectedChat} messages={messages} loading={messagesLoading} onSend={sendMessage} onSendFile={sendMedia} onOpenGifts={() => setShowGiftStore(true)} sendBusy={sendBusy} onRefresh={() => loadMessages(selectedChat)}/>
    </section>
    {showGiftStore && <GiftStore balance={walletBalance} onBalanceChange={(balance) => { setWalletBalance(balance); loadWallet(); }} selectedChat={selectedChat} onClose={() => setShowGiftStore(false)} showToast={showToast}/>}
    <Toast toast={toast} onClose={hideToast}/>
  </main>;
}
