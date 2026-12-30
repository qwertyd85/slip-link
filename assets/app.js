/* SlipLink — 纯前端短链生成与点击统计 */
(function () {
  'use strict';

  const KEYS = { cfg: 'slip.cfg', links: 'slip.links', clicks: 'slip.clicks' };
  const MAX_LOCAL_CLICKS = 5000;
  const CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

  /* 部署到 GitHub Pages 时，把下面两行换成你自己的 Supabase 值，
     访客第一次打开页面就会默认连这个库（anon key 本就公开，安全靠 RLS 策略）。
     留空则默认走浏览器本地存储。 */
  const DEFAULT_SB = {
    url: 'https://urimnatiwwjvunpsucot.supabase.co',
    key: 'sb_publishable_fs_2UPAdYeeBSFoSmGBDvg_zHR7I0UA'
  };

  const SQL = `-- SlipLink · Supabase 建表 / 升级脚本
-- 在 Supabase 控制台 → SQL Editor 中整段执行一次即可（旧版表也可以直接重跑）
create table if not exists links (
  code       text primary key,
  url        text not null,
  created_at timestamptz not null default now(),
  note       text,
  enabled    boolean not null default true,
  expires_at timestamptz,
  pwd_hash   text
);

create table if not exists clicks (
  id       bigint generated always as identity primary key,
  code     text not null,
  ts       timestamptz not null default now(),
  referrer text,
  ua       text,
  lang     text,
  screen   text
);

create index if not exists clicks_code_ts_idx on clicks (code, ts desc);

-- 从旧版升级：如果已经建过 links 表，补上新增的列
alter table links add column if not exists note text;
alter table links add column if not exists enabled boolean not null default true;
alter table links add column if not exists expires_at timestamptz;
alter table links add column if not exists pwd_hash text;

-- 演示用开放策略：生产环境请改成登录用户才能读写
alter table links  enable row level security;
alter table clicks enable row level security;

drop policy if exists "public read links" on links;
create policy "public read links"   on links  for select using (true);
drop policy if exists "public insert links" on links;
create policy "public insert links" on links  for insert with check (true);
drop policy if exists "public update links" on links;
create policy "public update links" on links  for update using (true) with check (true);
drop policy if exists "public delete links" on links;
create policy "public delete links" on links  for delete using (true);

drop policy if exists "public read clicks" on clicks;
create policy "public read clicks"   on clicks for select using (true);
drop policy if exists "public insert clicks" on clicks;
create policy "public insert clicks" on clicks for insert with check (true);
drop policy if exists "public delete clicks" on clicks;
create policy "public delete clicks" on clicks for delete using (true);

-- 表权限：新版项目不再自动给 anon 授权，缺这段会报 42501 permission denied
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on links  to anon, authenticated;
grant select, insert, delete on clicks to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;`;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

  let cfg = loadCfg();
  let links = [];
  let clicks = [];

  /* ---------- 本地存储 ---------- */

  function readLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function writeLocal(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      toast('本地存储写入失败：' + err.message, 'error');
    }
  }

  function loadCfg() {
    const saved = readLocal(KEYS.cfg, null);
    if (saved && (saved.url || saved.mode)) {
      return {
        mode: saved.mode === 'supabase' ? 'supabase' : 'local',
        url: saved.url || '',
        key: saved.key || ''
      };
    }
    if (DEFAULT_SB.url && DEFAULT_SB.key) {
      return { mode: 'supabase', url: DEFAULT_SB.url, key: DEFAULT_SB.key };
    }
    return { mode: 'local', url: '', key: '' };
  }

  function saveCfg(next) {
    cfg = next;
    writeLocal(KEYS.cfg, next);
  }

  /* ---------- 数据源（Supabase REST / localStorage） ---------- */

  function useSupabase() {
    return cfg.mode === 'supabase' && /^https?:\/\//.test(cfg.url) && cfg.key;
  }

  function sbEndpoint(path) {
    return cfg.url.replace(/\/+$/, '') + '/rest/v1/' + path;
  }

  // 旧版 anon / service_role 是 JWT（eyJ...），要同时放 apikey 和 Authorization；
  // 新版 sb_publishable_ / sb_secret_ 不是 JWT，只放 apikey 即可，否则会被判为非法 token
  function authHeaders(key) {
    const headers = { apikey: key };
    if (/^ey[A-Za-z0-9_-]+\./.test(key)) headers.Authorization = 'Bearer ' + key;
    return headers;
  }

  async function sbRequest(path, options) {
    const opts = options || {};
    const headers = Object.assign(authHeaders(cfg.key), {
      'Content-Type': 'application/json'
    }, opts.headers || {});
    const res = await fetch(sbEndpoint(path), Object.assign({}, opts, { headers: headers }));
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).message || ''; } catch (err) { /* ignore */ }
      throw new Error('Supabase 请求失败 HTTP ' + res.status + (detail ? '：' + detail : ''));
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  const db = {
    async listLinks() {
      if (useSupabase()) {
        return await sbRequest('links?select=*&order=created_at.desc');
      }
      return readLocal(KEYS.links, []);
    },

    async getLink(code) {
      if (useSupabase()) {
        const rows = await sbRequest('links?code=eq.' + encodeURIComponent(code) + '&select=*');
        return rows && rows[0] ? rows[0] : null;
      }
      return readLocal(KEYS.links, []).find((l) => l.code === code) || null;
    },

    async createLink(link) {
      if (useSupabase()) {
        await sbRequest('links', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(link)
        });
        return;
      }
      const arr = readLocal(KEYS.links, []);
      arr.unshift(link);
      writeLocal(KEYS.links, arr);
    },

    async deleteLink(code) {
      if (useSupabase()) {
        await sbRequest('links?code=eq.' + encodeURIComponent(code), { method: 'DELETE' });
        await sbRequest('clicks?code=eq.' + encodeURIComponent(code), { method: 'DELETE' });
        return;
      }
      writeLocal(KEYS.links, readLocal(KEYS.links, []).filter((l) => l.code !== code));
      writeLocal(KEYS.clicks, readLocal(KEYS.clicks, []).filter((c) => c.code !== code));
    },

    async updateLink(code, patch) {
      if (useSupabase()) {
        await sbRequest('links?code=eq.' + encodeURIComponent(code), {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(patch)
        });
        return;
      }
      const arr = readLocal(KEYS.links, []);
      const idx = arr.findIndex((l) => l.code === code);
      if (idx >= 0) {
        arr[idx] = Object.assign({}, arr[idx], patch);
        writeLocal(KEYS.links, arr);
      }
    },

    async recordClick(row) {
      if (useSupabase()) {
        await sbRequest('clicks', {
          method: 'POST',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(row)
        });
        return;
      }
      const arr = readLocal(KEYS.clicks, []);
      arr.push(row);
      if (arr.length > MAX_LOCAL_CLICKS) arr.splice(0, arr.length - MAX_LOCAL_CLICKS);
      writeLocal(KEYS.clicks, arr);
    },

    async listClicks(limit) {
      const max = limit || 2000;
      if (useSupabase()) {
        return await sbRequest('clicks?select=code,ts,referrer,ua,lang,screen&order=ts.desc&limit=' + max);
      }
      return readLocal(KEYS.clicks, [])
        .slice()
        .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
        .slice(0, max);
    }
  };

  /* ---------- 工具函数 ---------- */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function toast(message, type) {
    const el = $('#toast');
    el.textContent = message;
    el.className = 'toast' + (type === 'error' ? ' error' : '');
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { el.hidden = true; }, 2800);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制到剪贴板');
    } catch (err) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        toast('已复制到剪贴板');
      } catch (e2) {
        toast('复制失败，请手动选中复制', 'error');
      }
      document.body.removeChild(ta);
    }
  }

  function normalizeUrl(raw) {
    let value = String(raw || '').trim();
    if (!value) throw new Error('请填写目标地址');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
    let parsed;
    try {
      parsed = new URL(value);
    } catch (err) {
      throw new Error('地址格式不正确');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('只支持 http / https 链接');
    }
    return parsed.href;
  }

  function baseUrl() {
    return location.href.split('#')[0];
  }

  function shortUrl(code) {
    return baseUrl() + '#' + code;
  }

  function hostOf(url) {
    try { return new URL(url).hostname; } catch (err) { return url; }
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function dayKey(input) {
    const d = new Date(input);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatTime(input) {
    const d = new Date(input);
    if (isNaN(d.getTime())) return '—';
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatDate(input) {
    const d = new Date(input);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseUA(ua) {
    const s = String(ua || '');
    let browser = '其他';
    if (/Edg\//.test(s)) browser = 'Edge';
    else if (/OPR\/|Opera/.test(s)) browser = 'Opera';
    else if (/Firefox\//.test(s)) browser = 'Firefox';
    else if (/Chrome\//.test(s)) browser = 'Chrome';
    else if (/Safari\//.test(s)) browser = 'Safari';
    else if (/curl|bot|spider/i.test(s)) browser = '机器人';
    let device = '桌面端';
    if (/iPad|Tablet/i.test(s)) device = '平板';
    else if (/Mobile|Android|iPhone|iPod/i.test(s)) device = '移动端';
    return { browser: browser, device: device };
  }

  function refName(referrer) {
    if (!referrer) return '直接访问';
    try {
      return new URL(referrer).hostname.replace(/^www\./, '');
    } catch (err) {
      return '其他来源';
    }
  }

  function randomCode(len) {
    let out = '';
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    return out;
  }

  /* ---------- 新增：密码哈希 / 有效期 / 状态 ---------- */

  async function hashPassword(password) {
    const data = new TextEncoder().encode('slip:' + password);
    if (window.crypto && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', data);
      return 'sha256:' + Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // 兜底：非安全上下文没有 crypto.subtle 时用 FNV-1a 双哈希（不是加密安全算法）
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < password.length; i++) {
      h1 = Math.imul(h1 ^ password.charCodeAt(i), 0x01000193);
      h2 = Math.imul(h2 ^ password.charCodeAt(i), 0x85ebca6b);
    }
    return 'fnv:' + (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
  }

  function isExpired(link) {
    return !!(link.expires_at && new Date(link.expires_at).getTime() <= Date.now());
  }

  function linkStatus(link) {
    if (link.enabled === false) return { label: '已停用', cls: 'off' };
    if (isExpired(link)) return { label: '已过期', cls: 'expired' };
    return { label: '正常', cls: 'ok' };
  }

  function parseHashCode() {
    const raw = location.hash.replace(/^#/, '').replace(/^\/?s\//, '').trim();
    return /^[A-Za-z0-9_-]{2,20}$/.test(raw) ? raw : '';
  }

  /* ---------- 弹窗 ---------- */

  function openModal(selector) {
    const modal = $(selector);
    if (!modal) return;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeModal(selector) {
    const modal = $(selector);
    if (!modal) return;
    modal.hidden = true;
    document.body.style.overflow = '';
  }

  function closeAllModals() {
    $$('.modal').forEach((m) => { m.hidden = true; });
    document.body.style.overflow = '';
  }

  /* ---------- 跳转模式 ---------- */

  let currentLink = null;
  let currentCode = '';
  let redirecting = false;

  function splashError(title, desc, isNotFound) {
    currentLink = null;
    currentCode = '';
    $('#splashSpinner').hidden = true;
    $('#splashTitle').textContent = title;
    $('#splashDesc').textContent = desc;
    $('#splashTarget').hidden = true;
    $('#splashPasswordForm').hidden = true;
    $('#splashFallback').hidden = true;
    $('#splashHome').hidden = false;
    document.title = title + ' · SlipLink';
    if (isNotFound) $('#splashHome').textContent = '返回首页生成一条新短链';
  }

  function resetSplash() {
    currentLink = null;
    currentCode = '';
    redirecting = false;
    $('#splashSpinner').hidden = false;
    $('#splashTitle').textContent = '正在跳转…';
    $('#splashDesc').textContent = '目标站点';
    $('#splashTarget').hidden = false;
    $('#splashTarget').textContent = '—';
    $('#splashPasswordForm').hidden = true;
    $('#splashPasswordMsg').textContent = '';
    $('#splashPassword').value = '';
    $('#splashFallback').hidden = true;
    $('#splashHome').hidden = true;
    $('#splashHome').textContent = '返回首页';
    document.title = '正在跳转… · SlipLink';
  }

  async function runRedirect(code) {
    $('#app').hidden = true;
    $('#splash').hidden = false;
    resetSplash();

    let link = null;
    try {
      link = await db.getLink(code);
    } catch (err) {
      splashError('无法连接数据源', err.message, false);
      return;
    }

    if (!link) {
      splashError('短链不存在', '这条短链不在当前数据源中，可能已被删除或换了数据源。', true);
      return;
    }
    if (link.enabled === false) {
      splashError('短链已停用', '这条短链已被创建者停用，暂时无法访问。', false);
      return;
    }
    if (isExpired(link)) {
      splashError('短链已过期', '这条短链已超过有效期（' + formatTime(link.expires_at) + '），不能再访问。', false);
      return;
    }

    currentLink = link;
    currentCode = code;

    if (link.pwd_hash) {
      $('#splashSpinner').hidden = true;
      $('#splashTitle').textContent = '此短链受密码保护';
      $('#splashDesc').textContent = '请输入访问密码后继续';
      $('#splashTarget').hidden = true;
      $('#splashPasswordForm').hidden = false;
      $('#splashPassword').focus();
      return;
    }

    await readyToLeave();
  }

  async function readyToLeave() {
    const link = currentLink;
    const code = currentCode;
    if (!link) return;

    $('#splashPasswordForm').hidden = true;
    $('#splashSpinner').hidden = false;
    $('#splashTitle').textContent = '正在跳转…';
    $('#splashDesc').textContent = '目标站点';
    $('#splashTarget').hidden = false;
    $('#splashTarget').textContent = hostOf(link.url);
    const fallback = $('#splashFallback');
    fallback.href = link.url;
    fallback.hidden = false;

    await performRedirect(link, code);
  }

  async function performRedirect(link, code) {
    if (redirecting) return;
    redirecting = true;

    const click = {
      code: code,
      ts: new Date().toISOString(),
      referrer: document.referrer || '',
      ua: navigator.userAgent,
      lang: navigator.language || '',
      screen: (window.screen ? window.screen.width + 'x' + window.screen.height : '')
    };

    await Promise.race([
      db.recordClick(click).catch(() => {}),
      sleep(900)
    ]);

    location.replace(link.url);
  }

  async function handlePasswordSubmit(event) {
    event.preventDefault();
    if (!currentLink) return;
    const input = $('#splashPassword');
    const value = input.value;
    if (!value) {
      $('#splashPasswordMsg').textContent = '请输入密码';
      return;
    }
    const hash = await hashPassword(value);
    if (hash !== currentLink.pwd_hash) {
      $('#splashPasswordMsg').textContent = '密码不正确，请重试';
      input.select();
      return;
    }
    $('#splashPasswordMsg').textContent = '';
    input.value = '';
    $('#splashPasswordForm').hidden = true;
    await readyToLeave();
  }

  /* ---------- 列表渲染 ---------- */

  function renderLinks() {
    const tbody = $('#linksBody');
    const table = $('#linksTable');
    const empty = $('#empty');

    if (!links.length) {
      empty.hidden = false;
      table.hidden = true;
      tbody.innerHTML = '';
      $('#summary').textContent = '';
      return;
    }

    empty.hidden = true;
    table.hidden = false;

    const counts = new Map();
    clicks.forEach((c) => counts.set(c.code, (counts.get(c.code) || 0) + 1));

    tbody.innerHTML = links.map((link) => {
      const url = shortUrl(link.code);
      const count = counts.get(link.code) || 0;
      const st = linkStatus(link);
      return '<tr>' +
        '<td>' +
          '<a class="short-link" href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url) + '</a>' +
          (link.note ? '<div class="link-note" title="' + esc(link.note) + '">' + esc(link.note) + '</div>' : '') +
          (link.pwd_hash ? '<div class="lock-mark" title="访问需要密码">🔒 密码保护</div>' : '') +
        '</td>' +
        '<td><a class="target" href="' + esc(link.url) + '" target="_blank" rel="noopener" title="' + esc(link.url) + '">' + esc(link.url) + '</a></td>' +
        '<td class="num">' + count + '</td>' +
        '<td>' +
          '<span class="status-pill ' + st.cls + '"' +
            (link.expires_at ? ' title="到期时间：' + esc(formatTime(link.expires_at)) + '"' : '') + '>' + st.label + '</span>' +
          (link.expires_at && st.cls === 'ok' ? '<div class="muted small">至 ' + esc(formatDate(link.expires_at)) + '</div>' : '') +
        '</td>' +
        '<td class="muted">' + esc(formatDate(link.created_at)) + '</td>' +
        '<td class="actions"><div class="row-actions">' +
          '<button class="btn linkish" type="button" data-copy="' + esc(link.code) + '">复制</button>' +
          '<button class="btn linkish" type="button" data-stats="' + esc(link.code) + '">统计</button>' +
          '<button class="btn linkish" type="button" data-qr="' + esc(link.code) + '">二维码</button>' +
          '<button class="btn linkish" type="button" data-toggle="' + esc(link.code) + '">' + (link.enabled === false ? '启用' : '停用') + '</button>' +
          '<button class="btn linkish" type="button" data-note-edit="' + esc(link.code) + '">改备注</button>' +
          '<button class="btn danger-link" type="button" data-del="' + esc(link.code) + '">删除</button>' +
        '</div>' +
        '</td>' +
      '</tr>';
    }).join('');

    const totalClicks = clicks.length;
    $('#summary').textContent = '共 ' + links.length + ' 条 · 累计 ' + totalClicks + ' 次点击';
  }

  async function refresh() {
    $('#summary').textContent = '加载中…';
    try {
      links = await db.listLinks();
      clicks = await db.listClicks();
      renderLinks();
    } catch (err) {
      links = [];
      clicks = [];
      renderLinks();
      $('#summary').textContent = '';
      toast(err.message, 'error');
    }
  }

  /* ---------- 生成短链 ---------- */

  async function uniqueCode() {
    const existing = new Set(links.map((l) => l.code));
    for (let i = 0; i < 8; i++) {
      const code = randomCode(6);
      if (!existing.has(code)) {
        if (useSupabase()) {
          const hit = await db.getLink(code);
          if (hit) continue;
        }
        return code;
      }
    }
    throw new Error('生成短码失败，请重试');
  }

  async function handleCreate(event) {
    event.preventDefault();
    const urlInput = $('#url');
    const slugInput = $('#slug');
    const submit = $('#createForm button[type=submit]');
    submit.disabled = true;

    try {
      const url = normalizeUrl(urlInput.value);
      let code = slugInput.value.trim();

      if (code) {
        if (!/^[A-Za-z0-9_-]{2,20}$/.test(code)) {
          throw new Error('短码只能包含字母、数字、- 和 _，长度 2–20');
        }
        const hit = await db.getLink(code);
        if (hit) throw new Error('短码「' + code + '」已被占用');
      } else {
        code = await uniqueCode();
      }

      const note = $('#note').value.trim();
      const expiry = $('#expiry').value;
      const password = $('#pwd').value;

      const link = { code: code, url: url, created_at: new Date().toISOString(), enabled: true };
      if (note) link.note = note.slice(0, 40);
      if (expiry) link.expires_at = new Date(Date.now() + Number(expiry) * 1000).toISOString();
      if (password) link.pwd_hash = await hashPassword(password);

      await db.createLink(link);
      urlInput.value = '';
      slugInput.value = '';
      $('#note').value = '';
      $('#expiry').value = '';
      $('#pwd').value = '';
      await refresh();

      $('#resultLink').textContent = shortUrl(code);
      $('#resultLink').href = shortUrl(code);
      $('#result').hidden = false;
      urlInput.focus();
      toast('短链已生成');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      submit.disabled = false;
    }
  }

  /* ---------- 统计 ---------- */

  function lastDays(count) {
    const out = [];
    const now = new Date();
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      out.push({
        key: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
        label: (d.getMonth() + 1) + '/' + d.getDate()
      });
    }
    return out;
  }

  function rankHtml(entries, total) {
    if (!entries.length) return '<p class="stats-empty">暂无数据</p>';
    const max = Math.max.apply(null, entries.map((e) => e.count));
    return '<div class="rank-list">' + entries.map((e) => {
      const width = max ? Math.max(4, Math.round((e.count / max) * 100)) : 0;
      return '<div class="rank-row">' +
        '<span class="rank-name" title="' + esc(e.name) + '">' + esc(e.name) + '</span>' +
        '<span class="rank-track"><span class="rank-fill" style="width:' + width + '%"></span></span>' +
        '<span class="rank-count">' + e.count + '</span>' +
      '</div>';
    }).join('') + '</div>';
  }

  function topEntries(map, limit) {
    return Object.keys(map)
      .map((name) => ({ name: name, count: map[name] }))
      .sort((a, b) => b.count - a.count)
      .slice(0, limit || 5);
  }

  function openStats(code) {
    const link = links.find((l) => l.code === code);
    if (!link) return toast('短链不存在', 'error');

    const rows = clicks.filter((c) => c.code === code);
    const total = rows.length;
    const unique = new Set(rows.map((c) => String(c.ua || '') + '|' + String(c.screen || ''))).size;
    const today = rows.filter((c) => dayKey(c.ts) === dayKey(new Date())).length;
    const latest = rows.length ? rows[0].ts : '';

    $('#statsTitle').textContent = '#' + code + (link.note ? ' · ' + link.note : '');
    $('#statsTarget').textContent = link.url;
    $('#statsTarget').href = link.url;

    const days = lastDays(7).map((d) => ({ key: d.key, label: d.label, count: 0 }));
    const dayIndex = new Map(days.map((d, i) => [d.key, i]));
    rows.forEach((c) => {
      const idx = dayIndex.get(dayKey(c.ts));
      if (idx != null) days[idx].count++;
    });
    const dayMax = Math.max.apply(null, days.map((d) => d.count).concat([1]));

    const refs = {};
    const browsers = {};
    rows.forEach((c) => {
      const ref = refName(c.referrer);
      refs[ref] = (refs[ref] || 0) + 1;
      const b = parseUA(c.ua).browser;
      browsers[b] = (browsers[b] || 0) + 1;
    });

    /* ---------- 统计升级：设备分布 / 时段分布 / 星期 × 时段热力图 ---------- */
    const devices = {};
    const hours = new Array(24).fill(0);
    const heat = Array.from({ length: 7 }, () => new Array(24).fill(0));
    rows.forEach((c) => {
      const device = parseUA(c.ua).device;
      devices[device] = (devices[device] || 0) + 1;
      const d = new Date(c.ts);
      if (!isNaN(d.getTime())) {
        hours[d.getHours()]++;
        heat[(d.getDay() + 6) % 7][d.getHours()]++;
      }
    });
    const weekNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const weekTotals = heat.map((row) => row.reduce((a, b) => a + b, 0));
    const peakHour = total ? hours.indexOf(Math.max.apply(null, hours)) : -1;
    const busiestWeek = total ? weekNames[weekTotals.indexOf(Math.max.apply(null, weekTotals))] : '—';

    const hourMax = Math.max.apply(null, hours.concat([1]));
    const hourBars = hours.map((n, h) => {
      const height = n ? Math.max(6, Math.round((n / hourMax) * 100)) : 2;
      return '<div class="bar-col">' +
        '<span class="bar-value">' + (n || '') + '</span>' +
        '<span class="bar" style="height:' + height + '%"></span>' +
        '<span class="bar-label">' + (h % 3 === 0 ? h : '') + '</span>' +
      '</div>';
    }).join('');

    let heatMax = 1;
    heat.forEach((row) => row.forEach((n) => { if (n > heatMax) heatMax = n; }));
    const heatHead = '<span class="hm-label"></span>' +
      Array.from({ length: 24 }, (_, h) => '<span class="hm-hour">' + (h % 3 === 0 ? h : '') + '</span>').join('');
    const heatRows = heat.map((row, w) =>
      '<span class="hm-label">' + weekNames[w] + '</span>' +
      row.map((n, h) => {
        const alpha = n ? Math.round((0.18 + 0.82 * (n / heatMax)) * 100) / 100 : 0;
        return '<span class="hm-cell"' + (n ? ' style="background:rgba(15,157,107,' + alpha + ')"' : '') +
          ' title="' + weekNames[w] + ' ' + h + ':00 · ' + n + ' 次"></span>';
      }).join('')
    ).join('');

    const recent = rows.slice(0, 10).map((c) => {
      const ua = parseUA(c.ua);
      return '<tr>' +
        '<td class="muted">' + esc(formatTime(c.ts)) + '</td>' +
        '<td>' + esc(refName(c.referrer)) + '</td>' +
        '<td>' + esc(ua.device) + '</td>' +
        '<td>' + esc(ua.browser) + '</td>' +
      '</tr>';
    }).join('');

    const bars = days.map((d) => {
      const h = d.count ? Math.max(6, Math.round((d.count / dayMax) * 100)) : 2;
      return '<div class="bar-col">' +
        '<span class="bar-value">' + (d.count || '') + '</span>' +
        '<span class="bar" style="height:' + h + '%"></span>' +
        '<span class="bar-label">' + esc(d.label) + '</span>' +
      '</div>';
    }).join('');

    $('#statsBody').innerHTML =
      '<div class="kpis">' +
        '<div class="kpi"><div class="label">总点击</div><div class="value">' + total + '</div></div>' +
        '<div class="kpi"><div class="label">独立访客（估算）</div><div class="value">' + unique + '</div></div>' +
        '<div class="kpi"><div class="label">今日点击</div><div class="value">' + today + '</div></div>' +
        '<div class="kpi"><div class="label">最近点击</div><div class="value small-value">' + (latest ? esc(formatTime(latest)) : '—') + '</div></div>' +
        '<div class="kpi"><div class="label">高峰时段</div><div class="value">' + (peakHour < 0 ? '—' : pad2(peakHour) + ':00') + '</div></div>' +
        '<div class="kpi"><div class="label">最活跃星期</div><div class="value small-value">' + busiestWeek + '</div></div>' +
      '</div>' +
      '<div class="chart-block"><h4>近 7 天点击</h4><div class="bars">' + bars + '</div></div>' +
      '<div class="chart-block"><h4>点击时段分布（0–23 时）</h4><div class="bars hours">' + hourBars + '</div></div>' +
      '<div class="chart-block"><h4>星期 × 时段 热力图</h4><div class="heatmap">' + heatHead + heatRows + '</div>' +
        '<p class="muted small heat-legend">颜色越深表示该时段点击越多，鼠标悬停可看具体次数。</p></div>' +
      '<div class="stats-grid">' +
        '<div><h4>来源 Top 5</h4>' + rankHtml(topEntries(refs, 5), total) + '</div>' +
        '<div><h4>浏览器分布</h4>' + rankHtml(topEntries(browsers, 5), total) + '</div>' +
        '<div><h4>设备分布</h4>' + rankHtml(topEntries(devices, 5), total) + '</div>' +
      '</div>' +
      '<div><h4>最近点击</h4>' +
        (recent
          ? '<table class="stats-table"><thead><tr><th>时间</th><th>来源</th><th>设备</th><th>浏览器</th></tr></thead><tbody>' + recent + '</tbody></table>'
          : '<p class="stats-empty">还没有点击记录，把短链发出去试试。</p>') +
      '</div>';

    openModal('#statsModal');
  }

  /* ---------- 设置 ---------- */

  function updateModeBadge() {
    const badge = $('#modeBadge');
    if (useSupabase()) {
      badge.textContent = 'Supabase · ' + hostOf(cfg.url);
      badge.classList.add('cloud');
    } else {
      badge.textContent = '本地存储';
      badge.classList.remove('cloud');
    }
    $('#btnSeed').hidden = useSupabase();
    $('#btnExport').hidden = useSupabase();
    $('#btnImport').hidden = useSupabase();
  }

  function fillSettings() {
    const mode = cfg.mode === 'supabase' ? 'supabase' : 'local';
    const radio = $('input[name=mode][value="' + mode + '"]');
    if (radio) radio.checked = true;
    $('#sbUrl').value = cfg.url || '';
    $('#sbKey').value = cfg.key || '';
    $('#sbFields').hidden = mode !== 'supabase';
  }

  async function testSupabase(url, key) {
    const endpoint = url.replace(/\/+$/, '') + '/rest/v1/links?select=code&limit=1';
    const res = await fetch(endpoint, { headers: authHeaders(key) });
    if (res.status === 404) throw new Error('未找到 links 表，请先在 SQL Editor 中执行建表 SQL');
    if (!res.ok) throw new Error('连接失败 HTTP ' + res.status + (res.status === 401 ? '，请检查 key 是否填错（不要用 secret key）' : ''));
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('返回格式异常，请检查 anon key 权限');
  }

  async function handleSettings(event) {
    event.preventDefault();
    const mode = ($('input[name=mode]:checked') || {}).value || 'local';
    const url = $('#sbUrl').value.trim();
    const key = $('#sbKey').value.trim();
    const submit = $('#settingsForm button[type=submit]');
    submit.disabled = true;

    try {
      if (mode === 'supabase') {
        if (!/^https?:\/\//.test(url)) throw new Error('请填写有效的 Supabase Project URL');
        if (!key) throw new Error('请填写 anon public key');
        await testSupabase(url, key);
      }
      saveCfg({ mode: mode, url: mode === 'supabase' ? url.replace(/\/+$/, '') : '', key: mode === 'supabase' ? key : '' });
      updateModeBadge();
      closeModal('#settingsModal');
      await refresh();
      toast(mode === 'supabase' ? '已切换到 Supabase' : '已切换到本地存储');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      submit.disabled = false;
    }
  }

  /* ---------- 示例数据 ---------- */

  async function seedDemo() {
    if (links.some((l) => l.code === 'demo1')) {
      toast('示例数据已经在列表里了');
      return;
    }
    const now = Date.now();
    const demos = [
      { code: 'demo1', url: 'https://developer.mozilla.org/zh-CN/docs/Web/API/URL', created_at: new Date(now - 6 * 864e5).toISOString() },
      { code: 'docs', url: 'https://github.com/miantiao-me/Sink', created_at: new Date(now - 4 * 864e5).toISOString() },
      { code: 'promo26', url: 'https://www.cloudflare.com/zh-cn/developer-platform/workers/', created_at: new Date(now - 2 * 864e5).toISOString() }
    ];

    const refs = ['', 'https://www.google.com/', 'https://github.com/', 'https://www.zhihu.com/', 'https://twitter.com/'];
    const uas = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
    ];
    const screens = ['1920x1080', '390x844', '1512x982', '412x915'];

    for (const demo of demos) {
      await db.createLink(demo);
      const n = 8 + Math.floor(Math.random() * 14);
      for (let i = 0; i < n; i++) {
        const ts = new Date(now - Math.floor(Math.random() * 7 * 864e5) - Math.floor(Math.random() * 36e5));
        await db.recordClick({
          code: demo.code,
          ts: ts.toISOString(),
          referrer: refs[Math.floor(Math.random() * refs.length)],
          ua: uas[Math.floor(Math.random() * uas.length)],
          lang: 'zh-CN',
          screen: screens[Math.floor(Math.random() * screens.length)]
        });
      }
    }
    await refresh();
    toast('示例数据已填充');
  }

  /* ---------- 二维码 ---------- */

  let qrCodeValue = '';

  function openQr(code) {
    const link = links.find((l) => l.code === code);
    if (!link) return toast('短链不存在', 'error');
    qrCodeValue = code;
    const url = shortUrl(code);
    $('#qrTitle').textContent = '二维码 · #' + code;
    $('#qrCode').textContent = url;
    const box = $('#qrBox');
    box.innerHTML = '';
    if (typeof QRCode === 'undefined') {
      box.textContent = '二维码库未加载';
    } else {
      new QRCode(box, {
        text: url,
        width: 232,
        height: 232,
        colorDark: '#16181d',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.M
      });
    }
    openModal('#qrModal');
  }

  function downloadQr() {
    if (!qrCodeValue) return;
    const canvas = $('#qrBox canvas');
    const img = $('#qrBox img');
    let data = '';
    try {
      if (canvas) data = canvas.toDataURL('image/png');
    } catch (err) {
      data = '';
    }
    if (!data && img && img.src) data = img.src;
    if (!data) return toast('二维码还没生成，请稍候再试', 'error');
    const a = document.createElement('a');
    a.href = data;
    a.download = 'slip-qr-' + qrCodeValue + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* ---------- 备份导出 / 导入（仅本地模式） ---------- */

  function exportBackup() {
    if (useSupabase()) return toast('备份导出仅支持本地模式', 'error');
    const payload = {
      app: 'SlipLink',
      version: 1,
      exported_at: new Date().toISOString(),
      links: readLocal(KEYS.links, []),
      clicks: readLocal(KEYS.clicks, [])
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'slip-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 ' + payload.links.length + ' 条短链、' + payload.clicks.length + ' 条点击记录');
  }

  async function importBackup(file) {
    if (useSupabase()) return toast('备份导入仅支持本地模式', 'error');
    let data = null;
    try {
      data = JSON.parse(await file.text());
    } catch (err) {
      return toast('导入失败：不是合法的 JSON 文件', 'error');
    }
    if (!data || !Array.isArray(data.links) || !Array.isArray(data.clicks)) {
      return toast('导入失败：文件里缺少 links / clicks 数组', 'error');
    }
    for (const l of data.links) {
      if (!l || typeof l.code !== 'string' || typeof l.url !== 'string') {
        return toast('导入失败：links 中有格式不对的条目', 'error');
      }
    }
    for (const c of data.clicks) {
      if (!c || typeof c.code !== 'string') {
        return toast('导入失败：clicks 中有格式不对的条目', 'error');
      }
    }
    if (!confirm('导入会覆盖当前浏览器里的 ' + readLocal(KEYS.links, []).length +
      ' 条短链和 ' + readLocal(KEYS.clicks, []).length + ' 条点击记录，确定继续吗？')) return;
    writeLocal(KEYS.links, data.links);
    writeLocal(KEYS.clicks, data.clicks);
    await refresh();
    toast('已导入 ' + data.links.length + ' 条短链、' + data.clicks.length + ' 条点击记录');
  }

  /* ---------- 事件绑定 ---------- */

  function bindEvents() {
    $('#createForm').addEventListener('submit', handleCreate);

    $('#btnCopyResult').addEventListener('click', () => {
      const text = $('#resultLink').textContent;
      if (text) copyText(text);
    });

    $('#btnSettings').addEventListener('click', () => {
      fillSettings();
      openModal('#settingsModal');
    });

    $('#settingsForm').addEventListener('submit', handleSettings);

    $$('input[name=mode]').forEach((radio) => {
      radio.addEventListener('change', () => {
        $('#sbFields').hidden = $('input[name=mode]:checked').value !== 'supabase';
      });
    });

    $('#linksBody').addEventListener('click', async (event) => {
      const copyBtn = event.target.closest('[data-copy]');
      if (copyBtn) return copyText(shortUrl(copyBtn.getAttribute('data-copy')));

      const statsBtn = event.target.closest('[data-stats]');
      if (statsBtn) return openStats(statsBtn.getAttribute('data-stats'));

      const qrBtn = event.target.closest('[data-qr]');
      if (qrBtn) return openQr(qrBtn.getAttribute('data-qr'));

      const toggleBtn = event.target.closest('[data-toggle]');
      if (toggleBtn) {
        const code = toggleBtn.getAttribute('data-toggle');
        const link = links.find((l) => l.code === code);
        if (!link) return;
        try {
          await db.updateLink(code, { enabled: link.enabled === false });
          await refresh();
          toast(link.enabled === false ? '已启用 #' + code : '已停用 #' + code);
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }

      const noteBtn = event.target.closest('[data-note-edit]');
      if (noteBtn) {
        const code = noteBtn.getAttribute('data-note-edit');
        const link = links.find((l) => l.code === code);
        if (!link) return;
        const next = prompt('给短链 #' + code + ' 设置备注名（留空可清除，最多 40 字）', link.note || '');
        if (next === null) return;
        const note = next.trim().slice(0, 40);
        try {
          await db.updateLink(code, { note: note });
          await refresh();
          toast(note ? '备注已更新' : '备注已清除');
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }

      const delBtn = event.target.closest('[data-del]');
      if (delBtn) {
        const code = delBtn.getAttribute('data-del');
        if (!confirm('删除短链 #' + code + ' ？点击记录也会一并删除。')) return;
        try {
          await db.deleteLink(code);
          await refresh();
          toast('已删除 #' + code);
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    $('#btnSeed').addEventListener('click', async (event) => {
      event.target.disabled = true;
      try {
        await seedDemo();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        event.target.disabled = false;
      }
    });

    $$('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modal = btn.closest('.modal');
        if (modal) closeModal('#' + modal.id);
      });
    });

    $$('.modal').forEach((modal) => {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) closeModal('#' + modal.id);
      });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeAllModals();
    });

    $('#btnCopySql').addEventListener('click', () => copyText(SQL));

    $('#splashPasswordForm').addEventListener('submit', handlePasswordSubmit);
    $('#btnQrDownload').addEventListener('click', downloadQr);
    $('#btnExport').addEventListener('click', exportBackup);
    $('#btnImport').addEventListener('click', () => $('#importFile').click());
    $('#importFile').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) await importBackup(file);
    });

    window.addEventListener('hashchange', () => {
      const code = parseHashCode();
      if (code) runRedirect(code);
    });
  }

  /* ---------- 启动 ---------- */

  function boot() {
    const code = parseHashCode();
    if (code) {
      runRedirect(code);
      return;
    }

    updateModeBadge();
    $('#sqlSnippet').textContent = SQL;
    bindEvents();
    if (cfg.mode === 'supabase' && !useSupabase()) {
      toast('Supabase 配置不完整，已回退到本地存储视图', 'error');
    }
    refresh();
  }

  boot();
})();
