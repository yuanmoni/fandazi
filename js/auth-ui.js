/*!
 * 饭搭子 · 账号与同步 UI（auth-ui.js）
 * ------------------------------------------------------------
 * 负责：
 *   - 登录 / 注册 / 邮箱验证提示 / 找回密码 / 修改密码 / 退出
 *   - 同步状态展示、手动同步
 *   - 旧数据迁移确认、版本冲突处理
 *   - JSON 导入导出、自动备份与恢复
 * 所有数据写入仍走原页面与 sync.js，不改统计规则。
 */
(function () {
  'use strict';

  var app = window.FandaziApp;
  var core = window.FandaziCore;
  var cloudLib = window.FandaziCloud;
  var syncLib = window.FandaziSync;
  var config = window.FANDAZI_CONFIG;

  if (!app || !core || !cloudLib || !syncLib || !config) {
    console.error('[饭搭子] 云端脚本加载不完整，已继续使用本机模式');
    return;
  }

  var els = {
    accountOverlay: document.getElementById('accountOverlay'),
    accountPanel: document.getElementById('accountPanel'),
    accountBody: document.getElementById('accountBody'),
    accountCloseBtn: document.getElementById('accountCloseBtn'),
    accountBtn: document.getElementById('accountBtn'),
    accountAvatar: document.getElementById('accountAvatar'),
    accountLabel: document.getElementById('accountLabel'),
    accountSub: document.getElementById('accountSub'),
    syncStatusBtn: document.getElementById('syncStatusBtn'),
    syncDot: document.getElementById('syncDot'),
    syncText: document.getElementById('syncText'),
    dialogOverlay: document.getElementById('dialogOverlay'),
    dialogTitle: document.getElementById('dialogTitle'),
    dialogBody: document.getElementById('dialogBody'),
    dialogActions: document.getElementById('dialogActions'),
    noticeToast: document.getElementById('noticeToast'),
    noticeBody: document.getElementById('noticeBody'),
    importFileInput: document.getElementById('importFileInput')
  };

  var ui = {
    open: false,
    busy: false,
    tab: 'signin',
    mode: 'main',
    error: '',
    message: '',
    emailDraft: '',
    awaitingVerify: '',
    resendAt: 0,
    recovery: false,
    lastUid: null,
    scrollLock: ''
  };

  var gateway = null;
  var engine = null;
  var unsubscribeAuth = null;
  var noticeTimer = null;
  var dialogActions = [];
  var lastFocused = null;

  function esc(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function trim(value) {
    return String(value === null || value === undefined ? '' : value).trim();
  }

  function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function info() {
    return engine ? engine.getInfo() : {
      state: config.isConfigured() ? 'signed-out' : 'unconfigured',
      configured: config.isConfigured(),
      email: null,
      userId: null,
      version: 0,
      lastSyncAt: null,
      pending: false,
      conflict: false,
      migration: null,
      error: '',
      errorHint: ''
    };
  }

  /* ------------------------------------------------------------------ */
  /* 状态展示                                                           */
  /* ------------------------------------------------------------------ */
  function statusModel(state) {
    var map = {
      unconfigured: { short: '仅本机', dot: 'bg-slate-300', foot: '记录仅保存在本机', tone: 'text-slate-500' },
      guest: { short: '仅本机', dot: 'bg-slate-300', foot: '记录仅保存在本机', tone: 'text-slate-500' },
      'signed-out': { short: '未登录', dot: 'bg-slate-300', foot: '记录仅保存在本机', tone: 'text-slate-500' },
      syncing: { short: '同步中…', dot: 'bg-blue-500 animate-pulse', foot: '正在同步到云端', tone: 'text-blue-600' },
      synced: { short: '已同步', dot: 'bg-emerald-500', foot: '已同步到云端', tone: 'text-emerald-600' },
      pending: { short: '待同步', dot: 'bg-amber-500', foot: '有修改待同步', tone: 'text-amber-600' },
      offline: { short: '离线 · 待同步', dot: 'bg-amber-500', foot: '离线中，修改暂存本机', tone: 'text-amber-600' },
      error: { short: '同步失败', dot: 'bg-rose-500', foot: '同步失败，修改已存本机', tone: 'text-rose-600' },
      conflict: { short: '有冲突', dot: 'bg-rose-500', foot: '云端有更新，待处理', tone: 'text-rose-600' },
      migration: { short: '待迁移', dot: 'bg-amber-500', foot: '本机旧数据待确认', tone: 'text-amber-600' }
    };
    return map[state] || map.unconfigured;
  }

  function renderStatus() {
    var current = info();
    var model = statusModel(current.state);
    var signedIn = Boolean(current.userId);

    if (current.userId !== ui.lastUid && ui.open) {
      ui.lastUid = current.userId;
      renderPanel();
    } else {
      ui.lastUid = current.userId;
    }

    if (els.accountLabel) {
      els.accountLabel.textContent = signedIn ? (current.email || '已登录') : (current.configured ? '本地模式' : '仅本机');
    }
    if (els.accountSub) {
      if (signedIn) {
        var sub = model.short;
        if (current.pending) sub += ' · 有草稿';
        els.accountSub.textContent = '已登录 · ' + sub;
      } else {
        els.accountSub.textContent = current.configured ? '登录后多设备同步' : '云端未配置，仅本机保存';
      }
    }
    if (els.accountAvatar) {
      els.accountAvatar.textContent = signedIn
        ? String(current.email || 'U').charAt(0).toUpperCase()
        : '👤';
      els.accountAvatar.className = 'grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12px] font-black ' +
        (signedIn ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500');
    }
    if (els.syncText) {
      els.syncText.textContent = signedIn && current.state === 'synced' && current.lastSyncAt
        ? '已同步 ' + core.formatClock(current.lastSyncAt)
        : model.short;
    }
    if (els.syncDot) {
      els.syncDot.className = 'h-1.5 w-1.5 shrink-0 rounded-full ' + model.dot;
    }
    if (els.syncStatusBtn) {
      els.syncStatusBtn.title = current.error || (signedIn
        ? '最近同步：' + core.formatRelative(current.lastSyncAt) + ' · 云端版本 v' + current.version
        : '本机模式');
    }
    app.setCloudFootNote(model.foot);
    updatePanelLive(current, model);
  }

  function updatePanelLive(current, model) {
    if (!ui.open) return;
    var stateEl = document.getElementById('panelSyncState');
    if (stateEl) {
      stateEl.textContent = model.short;
      stateEl.className = 'text-[11px] font-bold ' + model.tone;
    }
    var timeEl = document.getElementById('panelLastSync');
    if (timeEl) timeEl.textContent = signedInText(current);
    var versionEl = document.getElementById('panelVersion');
    if (versionEl) versionEl.textContent = current.version ? 'v' + current.version : '—';
    var errEl = document.getElementById('panelError');
    if (errEl) {
      if (current.error) {
        errEl.textContent = current.error + (current.errorHint ? '：' + current.errorHint : '');
        errEl.classList.remove('hidden');
      } else {
        errEl.classList.add('hidden');
      }
    }
  }

  function signedInText(current) {
    if (!current.lastSyncAt) return '尚未同步';
    return core.formatRelative(current.lastSyncAt) + '（' + core.formatDateTime(current.lastSyncAt) + '）';
  }

  /* ------------------------------------------------------------------ */
  /* 账号面板                                                           */
  /* ------------------------------------------------------------------ */
  function openPanel() {
    if (!els.accountOverlay) return;
    lastFocused = document.activeElement;
    ui.open = true;
    ui.error = '';
    ui.message = '';
    els.accountOverlay.classList.remove('hidden');
    els.accountOverlay.classList.add('flex');
    els.accountOverlay.setAttribute('aria-hidden', 'false');
    ui.scrollLock = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    renderPanel();
    window.setTimeout(function () {
      if (els.accountCloseBtn) els.accountCloseBtn.focus({ preventScroll: true });
    }, 30);
  }

  function closePanel() {
    ui.open = false;
    els.accountOverlay.classList.add('hidden');
    els.accountOverlay.classList.remove('flex');
    els.accountOverlay.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = ui.scrollLock || '';
    if (lastFocused && typeof lastFocused.focus === 'function') {
      lastFocused.focus({ preventScroll: true });
    }
  }

  function captureDraft() {
    var email = document.getElementById('authEmail') || document.getElementById('forgotEmail');
    if (email) ui.emailDraft = email.value;
  }

  function renderPanel() {
    if (!ui.open) return;
    captureDraft();
    var current = info();

    if (ui.recovery) {
      els.accountBody.innerHTML = recoveryView();
    } else if (ui.mode === 'forgot') {
      els.accountBody.innerHTML = forgotView();
    } else if (!config.isConfigured()) {
      els.accountBody.innerHTML = configIntroView();
    } else if (!current.userId) {
      els.accountBody.innerHTML = signedOutView(current);
    } else {
      els.accountBody.innerHTML = signedInView(current);
    }
  }

  function banner() {
    if (!ui.error && !ui.message) return '';
    if (ui.error) {
      return '<p class="mt-3 rounded-2xl border border-rose-100 bg-rose-50 px-3 py-2 text-[11px] font-semibold leading-5 text-rose-600" role="alert">' +
        esc(ui.error) + '</p>';
    }
    return '<p class="mt-3 rounded-2xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-[11px] font-semibold leading-5 text-emerald-700" role="status">' +
      esc(ui.message) + '</p>';
  }

  function field(label, inputHtml, hint) {
    return '<label class="block">' +
      '<span class="text-[11px] font-bold text-slate-600">' + esc(label) + '</span>' +
      inputHtml +
      (hint ? '<span class="mt-1 block text-[9px] leading-4 text-slate-400">' + hint + '</span>' : '') +
      '</label>';
  }

  function input(id, type, placeholder, autocomplete, value) {
    return '<input id="' + id + '" type="' + type + '" ' +
      (autocomplete ? 'autocomplete="' + autocomplete + '" ' : '') +
      'placeholder="' + esc(placeholder) + '" value="' + esc(value || '') + '" ' +
      'class="mt-1.5 h-11 w-full rounded-2xl border border-slate-200 bg-white px-3.5 text-[13px] font-medium text-slate-800 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10" />';
  }

  function primaryButton(label, attrs) {
    return '<button type="submit" ' + (attrs || '') + ' class="mt-1 flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-blue-600 text-[14px] font-bold text-white shadow-glow transition hover:bg-blue-700 active:scale-[0.99] focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-500/30 disabled:cursor-not-allowed disabled:opacity-50">' +
      label + '</button>';
  }

  function secondaryButton(label, action, extra) {
    return '<button type="button" data-action="' + action + '" ' + (extra || '') +
      ' class="flex h-10 w-full items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white text-[11.5px] font-bold text-slate-600 transition hover:border-blue-200 hover:text-blue-600 active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30">' +
      label + '</button>';
  }

  function authTabs() {
    var signin = ui.tab === 'signin';
    return '<div class="flex gap-1 rounded-2xl bg-slate-100 p-1" role="tablist" aria-label="登录或注册">' +
      '<button type="button" role="tab" aria-selected="' + signin + '" data-action="tab-signin" class="flex-1 rounded-xl py-2 text-[11px] font-bold transition ' +
        (signin ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500') + '">登录</button>' +
      '<button type="button" role="tab" aria-selected="' + (!signin) + '" data-action="tab-signup" class="flex-1 rounded-xl py-2 text-[11px] font-bold transition ' +
        (!signin ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500') + '">注册</button>' +
      '</div>';
  }

  function authForm() {
    var signup = ui.tab === 'signup';
    return '<form id="authForm" class="mt-3 space-y-3" novalidate>' +
      field('邮箱', input('authEmail', 'email', 'you@example.com', 'email', ui.emailDraft)) +
      field('密码', input('authPassword', 'password', signup ? '至少 6 位' : '你的密码', signup ? 'new-password' : 'current-password')) +
      (signup ? field('确认密码', input('authPassword2', 'password', '再输一次', 'new-password')) : '') +
      '<p class="text-[9px] leading-4 text-slate-400">' +
        (signup
          ? '注册后 Supabase 会发送验证邮件；点开邮件里的链接即可完成验证。'
          : '密码由 Supabase Auth 加密保存，本站不接触明文密码。') +
      '</p>' +
      primaryButton(ui.busy ? '请稍候…' : (signup ? '创建账号' : '登录'), ui.busy ? 'disabled' : '') +
      (signup ? '' : '<button type="button" data-action="forgot" class="mx-auto block text-[10px] font-bold text-blue-600 underline decoration-blue-200 underline-offset-4">忘记密码？</button>') +
      '</form>';
  }

  function localTools(infoObj) {
    var backups = engine ? engine.listBackups() : [];
    var legacy = engine ? engine.readLegacy() : { hadData: false, counts: { dishes: 0, records: 0 } };
    var backupHtml = '';

    if (backups.length > 0) {
      backupHtml = '<div class="mt-3 border-t border-dashed border-slate-200 pt-2.5">' +
        '<p class="text-[10px] font-bold text-slate-500">本机自动备份 · 最近 ' + backups.length + ' 份</p>' +
        '<ul class="mt-2 space-y-1.5">' +
        backups.map(function (backup) {
          return '<li class="flex items-center gap-2 rounded-xl bg-slate-50 px-2.5 py-2">' +
            '<div class="min-w-0 flex-1">' +
              '<p class="truncate text-[10px] font-bold text-slate-600">' + esc(reasonLabel(backup.reason)) + '</p>' +
              '<p class="mt-0.5 text-[9px] text-slate-400">' + core.formatDateTime(backup.at) + ' · 菜 ' +
                (backup.counts ? backup.counts.dishes : 0) + ' / 记录 ' + (backup.counts ? backup.counts.records : 0) + '</p>' +
            '</div>' +
            '<button type="button" data-action="restore-backup" data-backup-id="' + esc(backup.id) + '" class="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9px] font-bold text-slate-500">恢复</button>' +
            '<button type="button" data-action="download-backup" data-backup-id="' + esc(backup.id) + '" class="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9px] font-bold text-slate-500">下载</button>' +
          '</li>';
        }).join('') +
        '</ul></div>';
    }

    return '<section class="mt-3 rounded-[24px] bg-white p-4 shadow-card">' +
      '<div class="flex items-center justify-between">' +
        '<p class="text-[12px] font-bold text-slate-700">数据备份</p>' +
        '<span class="text-[9px] font-medium text-slate-400">JSON · 含全部历史</span>' +
      '</div>' +
      '<p class="mt-1 text-[10px] leading-5 text-slate-400">换域名、换电脑、清理浏览器之前，先导出一份。</p>' +
      '<div class="mt-3 grid grid-cols-2 gap-2">' +
        '<button type="button" data-action="export" class="flex h-10 items-center justify-center gap-1 rounded-xl bg-blue-50 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100 active:scale-[0.99]">⬇️ 导出 JSON</button>' +
        '<button type="button" data-action="import" class="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-600 transition hover:border-blue-200 hover:text-blue-600 active:scale-[0.99]">⬆️ 导入 JSON</button>' +
      '</div>' +
      (legacy.hadData && infoObj.userId ? '<button type="button" data-action="upload-legacy" class="mt-2 flex h-10 w-full items-center justify-center gap-1 rounded-xl border border-amber-200 bg-amber-50 text-[10.5px] font-bold text-amber-700 transition hover:bg-amber-100">' +
        '上传本机旧数据（菜 ' + legacy.counts.dishes + ' / 记录 ' + legacy.counts.records + '）</button>' : '') +
      backupHtml +
      '</section>';
  }

  function reasonLabel(reason) {
    var map = {
      export: '导出前备份',
      'before-import': '导入前自动备份',
      'before-migration': '迁移前自动备份',
      'before-restore': '恢复前自动备份',
      'before-upload-local': '上传本机数据前备份',
      'conflict-local': '冲突：本机修改备份',
      'conflict-cloud': '冲突：云端数据备份',
      manual: '手动备份'
    };
    return map[reason] || '自动备份';
  }

  function advancedView() {
    return '<details class="mt-3 rounded-[24px] border border-slate-200 bg-white p-4">' +
      '<summary class="cursor-pointer text-[11px] font-bold text-slate-500">高级设置 · Supabase 连接</summary>' +
      '<form id="configForm" class="mt-3 space-y-3" novalidate>' +
        field('Project URL', input('configUrl', 'url', 'https://xxxx.supabase.co', 'off', config.supabaseUrl)) +
        field('anon / publishable key', input('configKey', 'password', 'sb_publishable_... 或 eyJ...', 'off', config.supabaseAnonKey)) +
        '<p class="text-[9px] leading-4 text-slate-400">anon key 本来就是公开的，数据安全由数据库 RLS 保护。绝对不要填 service_role 密钥。</p>' +
        '<div class="grid grid-cols-2 gap-2">' +
          '<button type="submit" class="h-10 rounded-xl bg-slate-900 text-[11px] font-bold text-white">保存并重载</button>' +
          '<button type="button" data-action="clear-config" class="h-10 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-500">清除临时配置</button>' +
        '</div>' +
      '</form>' +
      '<p class="mt-2 text-[9px] leading-4 text-slate-400">正式部署建议直接修改 web/js/config.js；浏览器的临时配置只影响当前设备。</p>' +
    '</details>';
  }

  function signedOutView(current) {
    var legacy = engine ? engine.readLegacy() : { hadData: false, counts: { dishes: 0, records: 0 } };
    var verifyHtml = '';

    if (ui.awaitingVerify) {
      verifyHtml = '<section class="mt-3 rounded-[24px] border border-blue-100 bg-blue-50/70 p-4">' +
        '<p class="text-[12px] font-bold text-blue-800">验证邮件已发送</p>' +
        '<p class="mt-1 text-[10px] leading-5 text-blue-700/80">请到 <span class="font-bold">' + esc(ui.awaitingVerify) + '</span> 收件箱点开确认链接，再回来登录。没收到可以检查垃圾邮件，或重新发送。</p>' +
        '<div class="mt-3 grid grid-cols-2 gap-2">' +
          '<button type="button" data-action="resend-verify" ' + resendDisabled() + ' class="h-9 rounded-xl bg-white text-[10px] font-bold text-blue-700 shadow-sm disabled:opacity-50">' +
            (resendDisabled() ? '稍后可重发' : '重发验证邮件') + '</button>' +
          '<button type="button" data-action="dismiss-verify" class="h-9 rounded-xl border border-blue-200 bg-transparent text-[10px] font-bold text-blue-700">我已验证，去登录</button>' +
        '</div>' +
      '</section>';
    }

    return '<section class="rounded-[24px] bg-white p-4 shadow-card">' +
      '<p class="text-[12px] font-bold text-slate-700">登录后，手机和电脑共用同一份菜单与记录</p>' +
      '<p class="mt-1 text-[10px] leading-5 text-slate-400">账号密码由 Supabase Auth 管理；未登录时继续使用本机数据，不会上传。</p>' +
      '<div class="mt-3">' + authTabs() + authForm() + '</div>' +
      banner() +
      verifyHtml +
      (legacy.hadData
        ? '<p class="mt-3 rounded-2xl border border-amber-100 bg-amber-50 px-3 py-2 text-[10px] leading-5 text-amber-700">本机有旧数据：菜 ' +
          legacy.counts.dishes + ' 道、记录 ' + legacy.counts.records + ' 条。登录后如果云端为空，会先询问你是否导入，不会自动覆盖。</p>'
        : '') +
    '</section>' + localTools(current) + advancedView();
  }

  function signedInView(current) {
    var verified = Boolean(current.emailConfirmed);
    var emailStatus = verified ? '邮箱已验证' : '邮箱未验证';
    var backups = engine.listBackups();
    var legacy = engine.readLegacy();
    var status = statusModel(current.state);
    var avatar = esc(String(current.email || 'U').charAt(0).toUpperCase());

    return '<section class="rounded-[24px] bg-white p-4 shadow-card">' +
      '<div class="flex items-center gap-3">' +
        '<div class="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-blue-600 text-[17px] font-black text-white">' + avatar + '</div>' +
        '<div class="min-w-0 flex-1">' +
          '<p id="panelEmail" class="truncate text-[13px] font-black text-slate-900">' + esc(current.email || '已登录') + '</p>' +
          '<p class="mt-0.5 text-[9px] font-medium text-slate-400">' + emailStatus + ' · ID ' + esc(String(current.userId || '').slice(0, 8)) + '</p>' +
        '</div>' +
        '<span class="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[9px] font-bold text-emerald-600">云端</span>' +
      '</div>' +

      '<div class="mt-3 rounded-2xl bg-slate-50 p-3">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<span class="text-[10px] font-bold text-slate-500">同步状态</span>' +
          '<span id="panelSyncState" class="text-[11px] font-bold ' + status.tone + '">' + status.short + '</span>' +
        '</div>' +
        '<div class="mt-2 space-y-1.5 text-[10px]">' +
          '<div class="flex items-center justify-between gap-2"><span class="text-slate-400">最近同步</span><span id="panelLastSync" class="truncate font-semibold text-slate-600">' + esc(signedInText(current)) + '</span></div>' +
          '<div class="flex items-center justify-between gap-2"><span class="text-slate-400">云端版本</span><span id="panelVersion" class="font-semibold text-slate-600">' + (current.version ? 'v' + current.version : '—') + '</span></div>' +
        '</div>' +
        '<p id="panelError" class="' + (current.error ? '' : 'hidden ') + 'mt-2 rounded-xl bg-rose-50 px-2.5 py-1.5 text-[9px] leading-4 text-rose-600">' +
          esc(current.error + (current.errorHint ? '：' + current.errorHint : '')) + '</p>' +
        '<button type="button" data-action="sync-now" class="mt-2.5 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-white text-[10.5px] font-bold text-blue-700 shadow-sm transition hover:bg-blue-50 active:scale-[0.99]">🔄 立即同步 / 刷新云端</button>' +
      '</div>' +

      (current.conflict
        ? '<button type="button" data-action="show-conflict" class="mt-2 flex w-full items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-left text-[10px] font-bold text-rose-700"><span>⚠️ 有一个同步冲突待处理</span><span>去处理 ›</span></button>'
        : '') +

      banner() +

      '<div class="mt-3 flex items-center justify-between border-t border-dashed border-slate-200 pt-2.5">' +
        '<p class="text-[10px] leading-4 text-slate-400">' +
          (verified ? '邮箱已验证，可以正常找回密码' : '邮箱还没验证：部分项目会限制登录或找回密码') +
        '</p>' +
        (verified ? '' : '<button type="button" data-action="resend-verify" ' + resendDisabled() + ' class="shrink-0 text-[9px] font-bold text-blue-600 disabled:opacity-40">重发验证</button>') +
      '</div>' +
    '</section>' +

    '<section class="mt-3 rounded-[24px] bg-white p-4 shadow-card">' +
      '<p class="text-[12px] font-bold text-slate-700">数据</p>' +
      '<div class="mt-3 grid grid-cols-2 gap-2">' +
        '<button type="button" data-action="export" class="flex h-10 items-center justify-center gap-1 rounded-xl bg-blue-50 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100">⬇️ 导出 JSON</button>' +
        '<button type="button" data-action="import" class="flex h-10 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-600 transition hover:border-blue-200 hover:text-blue-600">⬆️ 导入 JSON</button>' +
      '</div>' +
      (legacy.hadData
        ? '<button type="button" data-action="upload-legacy" class="mt-2 flex h-10 w-full items-center justify-center gap-1 rounded-xl border border-amber-200 bg-amber-50 text-[10.5px] font-bold text-amber-700">上传本机旧数据（菜 ' + legacy.counts.dishes + ' / 记录 ' + legacy.counts.records + '）</button>'
        : '') +
      (backups.length > 0
        ? '<div class="mt-3 border-t border-dashed border-slate-200 pt-2.5"><p class="text-[10px] font-bold text-slate-500">本机自动备份</p>' +
          '<ul class="mt-2 space-y-1.5">' + backups.map(function (backup) {
            return '<li class="flex items-center gap-2 rounded-xl bg-slate-50 px-2.5 py-2">' +
              '<div class="min-w-0 flex-1"><p class="truncate text-[10px] font-bold text-slate-600">' + esc(reasonLabel(backup.reason)) + '</p>' +
              '<p class="mt-0.5 text-[9px] text-slate-400">' + core.formatDateTime(backup.at) + ' · 菜 ' +
                (backup.counts ? backup.counts.dishes : 0) + ' / 记录 ' + (backup.counts ? backup.counts.records : 0) + '</p></div>' +
              '<button type="button" data-action="restore-backup" data-backup-id="' + esc(backup.id) + '" class="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9px] font-bold text-slate-500">恢复</button>' +
            '</li>';
          }).join('') + '</ul></div>'
        : '') +
    '</section>' +

    '<details class="mt-3 rounded-[24px] bg-white p-4 shadow-card">' +
      '<summary class="cursor-pointer text-[11px] font-bold text-slate-600">修改密码</summary>' +
      '<form id="changePasswordForm" class="mt-3 space-y-3" novalidate>' +
        field('当前密码', input('currentPassword', 'password', '验证身份', 'current-password')) +
        field('新密码', input('newPassword', 'password', '至少 6 位', 'new-password')) +
        field('确认新密码', input('newPassword2', 'password', '再输一次', 'new-password')) +
        '<button type="submit" class="h-10 w-full rounded-xl bg-slate-900 text-[11px] font-bold text-white">更新密码</button>' +
      '</form>' +
    '</details>' +

    advancedView() +

    '<button type="button" data-action="signout" class="mt-3 flex h-11 w-full items-center justify-center gap-1 rounded-2xl border border-rose-200 bg-white text-[11.5px] font-bold text-rose-600 transition hover:bg-rose-50 active:scale-[0.99]">退出登录</button>' +
    '<p class="mt-2 text-center text-[9px] leading-4 text-slate-400">退出后本机访客数据仍保留；当前账号未同步的修改会先留在本机队列，下次登录继续上传。</p>';
  }

  function resendDisabled() {
    var left = Math.ceil((ui.resendAt - Date.now()) / 1000);
    return left > 0 ? 'disabled' : '';
  }

  function forgotView() {
    return '<section class="rounded-[24px] bg-white p-4 shadow-card">' +
      '<button type="button" data-action="back-signin" class="text-[10px] font-bold text-slate-400">‹ 返回登录</button>' +
      '<p class="mt-3 text-[13px] font-black text-slate-900">找回密码</p>' +
      '<p class="mt-1 text-[10px] leading-5 text-slate-400">输入注册邮箱，Supabase 会发送重置链接。链接默认 1 小时内有效。</p>' +
      '<form id="forgotForm" class="mt-3 space-y-3" novalidate>' +
        field('邮箱', input('forgotEmail', 'email', 'you@example.com', 'email', ui.emailDraft)) +
        primaryButton(ui.busy ? '发送中…' : '发送重置邮件', ui.busy ? 'disabled' : '') +
      '</form>' + banner() +
    '</section>';
  }

  function recoveryView() {
    return '<section class="rounded-[24px] bg-white p-4 shadow-card">' +
      '<span class="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[9px] font-bold text-amber-700">🔐 重置链接已验证</span>' +
      '<p class="mt-3 text-[14px] font-black text-slate-900">设置新密码</p>' +
      '<p class="mt-1 text-[10px] leading-5 text-slate-400">设置完成后会用新密码重新登录；其他设备需要重新登录。</p>' +
      '<form id="recoveryForm" class="mt-3 space-y-3" novalidate>' +
        field('新密码', input('recoveryPassword', 'password', '至少 6 位', 'new-password')) +
        field('确认新密码', input('recoveryPassword2', 'password', '再输一次', 'new-password')) +
        primaryButton(ui.busy ? '保存中…' : '保存新密码', ui.busy ? 'disabled' : '') +
      '</form>' + banner() +
    '</section>';
  }

  function configIntroView() {
    return '<section class="rounded-[24px] bg-white p-4 shadow-card">' +
      '<p class="text-[12px] font-bold text-slate-700">还差一步：连接你的 Supabase 项目</p>' +
      '<p class="mt-1 text-[10px] leading-5 text-slate-400">网站本身已经可以离线使用。要启用邮箱账号和多设备同步，请填写项目 URL 与 anon key；正式部署建议直接修改 <span class="font-mono text-[9px] text-slate-500">web/js/config.js</span>。</p>' +
      '<form id="configForm" class="mt-3 space-y-3" novalidate>' +
        field('Project URL', input('configUrl', 'url', 'https://xxxx.supabase.co', 'off', config.supabaseUrl)) +
        field('anon / publishable key', input('configKey', 'password', 'sb_publishable_... 或 eyJ...', 'off', config.supabaseAnonKey)) +
        '<button type="submit" class="h-11 w-full rounded-2xl bg-blue-600 text-[12px] font-bold text-white">保存并重载</button>' +
      '</form>' +
      '<p class="mt-2 text-[9px] leading-4 text-slate-400">anon key 可以公开，但不能填 service_role。数据库建表与 RLS 见项目 <span class="font-mono">supabase/schema.sql</span>。</p>' +
      banner() +
    '</section>' + localTools(info());
  }

  /* ------------------------------------------------------------------ */
  /* 通用弹窗                                                           */
  /* ------------------------------------------------------------------ */
  function openDialog(options) {
    dialogActions = options.actions || [];
    els.dialogTitle.textContent = options.title || '提示';
    els.dialogBody.innerHTML = options.body || '';
    els.dialogActions.innerHTML = dialogActions.map(function (action, index) {
      var style = action.variant === 'primary'
        ? 'bg-blue-600 text-white hover:bg-blue-700'
        : action.variant === 'danger'
          ? 'bg-rose-600 text-white hover:bg-rose-700'
          : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300';
      return '<button type="button" data-dialog-index="' + index + '" class="flex h-11 w-full items-center justify-center rounded-2xl text-[12px] font-bold transition active:scale-[0.99] ' + style + '">' +
        esc(action.label) + '</button>';
    }).join('');
    els.dialogOverlay.classList.remove('hidden');
    els.dialogOverlay.classList.add('flex');
    els.dialogOverlay.setAttribute('aria-hidden', 'false');
  }

  function closeDialog() {
    els.dialogOverlay.classList.add('hidden');
    els.dialogOverlay.classList.remove('flex');
    els.dialogOverlay.setAttribute('aria-hidden', 'true');
    dialogActions = [];
  }

  function confirmDialog(options) {
    return new Promise(function (resolve) {
      openDialog({
        title: options.title,
        body: options.body,
        actions: [
          {
            label: options.cancelLabel || '取消',
            onClick: function () { resolve(false); }
          },
          {
            label: options.confirmLabel || '确定',
            variant: options.danger ? 'danger' : 'primary',
            onClick: function () { resolve(true); }
          }
        ]
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 提示                                                               */
  /* ------------------------------------------------------------------ */
  function notice(message, type) {
    if (!els.noticeBody) return;
    els.noticeBody.textContent = message;
    els.noticeBody.className = 'max-w-[360px] translate-y-0 rounded-2xl px-4 py-2.5 text-center text-[12px] font-semibold leading-5 shadow-xl transition duration-200 ' +
      (type === 'error' ? 'bg-rose-600/95 text-white' : type === 'success' ? 'bg-emerald-600/95 text-white' : 'bg-slate-900/95 text-white');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      els.noticeBody.className = 'max-w-[360px] translate-y-2 rounded-2xl bg-slate-900/95 px-4 py-2.5 text-center text-[12px] font-semibold leading-5 text-white opacity-0 shadow-xl transition duration-200';
    }, 3200);
  }

  /* ------------------------------------------------------------------ */
  /* 导出 / 导入                                                        */
  /* ------------------------------------------------------------------ */
  function download(filename, text) {
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function exportPayload() {
    var current = info();
    return core.buildExport(app.getSnapshot(), {
      userId: current.userId,
      userEmail: current.email,
      cloudVersion: current.version || null,
      lastSyncedAt: current.lastSyncAt ? new Date(current.lastSyncAt).toISOString() : null,
      origin: window.location.origin,
      deviceId: engine ? engine.deviceId : null
    });
  }

  function stamp() {
    var d = new Date();
    return String(d.getFullYear()) + core.pad2(d.getMonth() + 1) + core.pad2(d.getDate()) + '-' +
      core.pad2(d.getHours()) + core.pad2(d.getMinutes());
  }

  function doExport() {
    var payload = exportPayload();
    var backup = engine.saveBackup(payload.data, 'export');
    download('fandazi-backup-' + stamp() + '.json', JSON.stringify(payload, null, 2));
    notice('已导出 JSON（菜 ' + payload.counts.dishes + ' 道 / 记录 ' + payload.counts.records + ' 条）' + (backup ? '，并保留本机备份' : ''), 'success');
  }

  function handleImportFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      notice('文件超过 5MB，已拒绝导入', 'error');
      return;
    }
    file.text().then(function (text) {
      var validation = core.validateBackup(text);
      if (!validation.ok) {
        openDialog({
          title: '无法导入这个文件',
          body: '<p class="text-rose-600">' + validation.errors.map(esc).join('<br>') + '</p>' +
            '<p class="mt-2 text-[10px] text-slate-400">当前数据没有被改动。</p>',
          actions: [{ label: '知道了', variant: 'primary', onClick: function () {} }]
        });
        return;
      }

      var counts = validation.counts;
      var warnings = validation.warnings.length > 0
        ? '<ul class="mt-2 list-disc space-y-1 pl-4 text-[10px] text-amber-600">' + validation.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul>'
        : '';
      var signedIn = Boolean(info().userId);

      openDialog({
        title: '确认导入备份',
        body: '<p>菜品 <span class="font-bold text-slate-700">' + counts.dishes + '</span> 道，历史记录 <span class="font-bold text-slate-700">' + counts.records + '</span> 条，' +
          '有记录天数 ' + counts.days + ' 天，累计抽到 ' + counts.picks + ' 次。</p>' +
          '<p class="mt-2 text-[10px] text-slate-400">导出时间：' + esc(validation.meta.exportedAt ? new Date(validation.meta.exportedAt).toLocaleString('zh-CN') : '未知') + '</p>' +
          '<p class="mt-2 rounded-xl bg-amber-50 px-2.5 py-2 text-[10px] leading-5 text-amber-700">导入会覆盖当前' + (signedIn ? '账号云端' : '本机') + '数据。导入前会自动备份当前数据；导入后会核对数量。</p>' +
          warnings,
        actions: [
          { label: '取消', onClick: function () {} },
          {
            label: signedIn ? '导入并上传云端' : '导入到本机',
            variant: 'primary',
            onClick: function () {
              doImport(validation.snapshot, signedIn);
            }
          }
        ]
      });
    }).catch(function () {
      notice('读取文件失败', 'error');
    });
  }

  function doImport(snapshot, signedIn) {
    var before = engine.saveBackup(app.getSnapshot(), 'before-import');
    if (!before) {
      openDialog({
        title: '导入已取消',
        body: '<p class="text-rose-600">本机存储空间不足，无法创建导入前备份。请先导出并清理旧备份后再试。</p>',
        actions: [{ label: '知道了', variant: 'primary', onClick: function () {} }]
      });
      return;
    }

    engine.applyLocalSnapshot(snapshot, { upload: signedIn });
    var result = core.diffImport(snapshot, app.getSnapshot());
    if (!result.ok) {
      engine.restoreBackup(before.id);
      openDialog({
        title: '导入校验失败，已回滚',
        body: '<p>导入后的数据与备份不一致，已自动恢复导入前的数据。</p><p class="mt-2 text-rose-600">' + result.problems.map(esc).join('<br>') + '</p>',
        actions: [{ label: '知道了', variant: 'primary', onClick: function () {} }]
      });
      return;
    }

    var counts = core.snapshotCounts(snapshot);
    notice('导入完成并校验通过：菜 ' + counts.dishes + ' 道 / 记录 ' + counts.records + ' 条' + (signedIn ? '，正在上传云端' : ''), 'success');
    renderPanel();
    renderStatus();
  }

  /* ------------------------------------------------------------------ */
  /* 认证动作                                                           */
  /* ------------------------------------------------------------------ */
  function setBusy(busy) {
    ui.busy = busy;
    renderPanel();
  }

  function handleAuthSubmit(form) {
    if (ui.busy || !gateway) return;
    var email = trim(document.getElementById('authEmail').value).toLowerCase();
    var password = document.getElementById('authPassword').value;
    var confirmInput = document.getElementById('authPassword2');
    var confirm = confirmInput ? confirmInput.value : '';
    var signup = ui.tab === 'signup';

    ui.error = '';
    ui.message = '';
    ui.emailDraft = email;

    if (!validEmail(email)) { ui.error = '请输入正确的邮箱地址'; renderPanel(); return; }
    if (password.length < 6) { ui.error = '密码至少 6 位'; renderPanel(); return; }
    if (signup && password !== confirm) { ui.error = '两次输入的密码不一致'; renderPanel(); return; }

    ui.busy = true;
    renderPanel();

    var task = signup
      ? gateway.signUp(email, password, config.siteUrl)
      : gateway.signIn(email, password);

    task.then(function (data) {
      ui.busy = false;
      if (signup) {
        if (data && data.session) {
          engine.attachSession(data.session);
          ui.message = '注册成功，已登录';
          notice('注册成功，已登录', 'success');
        } else {
          ui.awaitingVerify = email;
          ui.message = '注册成功，请先完成邮箱验证';
        }
        ui.tab = 'signin';
      } else {
        if (!data || !data.session) throw new Error('登录未返回会话');
        ui.awaitingVerify = '';
        engine.attachSession(data.session);
        ui.message = '登录成功，正在同步…';
        notice('登录成功，正在同步', 'success');
      }
      renderPanel();
      renderStatus();
    }).catch(function (error) {
      ui.busy = false;
      ui.error = error && error.message ? error.message : '操作失败，请稍后重试';
      renderPanel();
    });
  }

  function handleForgotSubmit(form) {
    if (ui.busy || !gateway) return;
    var email = trim(document.getElementById('forgotEmail').value).toLowerCase();
    ui.emailDraft = email;
    if (!validEmail(email)) { ui.error = '请输入正确的邮箱地址'; renderPanel(); return; }

    ui.busy = true;
    ui.error = '';
    renderPanel();
    gateway.resetPassword(email, config.siteUrl).then(function () {
      ui.busy = false;
      ui.mode = 'main';
      ui.tab = 'signin';
      ui.message = '如果该邮箱已注册，重置链接已发送，请查收（含垃圾邮件）';
      notice('重置邮件已发送', 'success');
      renderPanel();
    }).catch(function (error) {
      ui.busy = false;
      ui.error = error.message || '发送失败';
      renderPanel();
    });
  }

  function handlePasswordUpdate(form, isRecovery) {
    if (ui.busy || !gateway) return;
    var newPassword = document.getElementById(isRecovery ? 'recoveryPassword' : 'newPassword').value;
    var confirm = document.getElementById(isRecovery ? 'recoveryPassword2' : 'newPassword2').value;
    var currentPassword = isRecovery ? '' : document.getElementById('currentPassword').value;

    ui.error = '';
    if (newPassword.length < 6) { ui.error = '新密码至少 6 位'; renderPanel(); return; }
    if (newPassword !== confirm) { ui.error = '两次输入的新密码不一致'; renderPanel(); return; }
    if (!isRecovery && !currentPassword) { ui.error = '请输入当前密码以验证身份'; renderPanel(); return; }

    ui.busy = true;
    renderPanel();

    var verify = isRecovery || !currentPassword
      ? Promise.resolve()
      : gateway.signIn(info().email, currentPassword);

    verify.then(function () {
      return gateway.updatePassword(newPassword);
    }).then(function () {
      ui.busy = false;
      ui.error = '';
      ui.recovery = false;
      ui.message = '密码已更新，请用新密码登录其他设备';
      if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      notice('密码已更新', 'success');
      renderPanel();
      renderStatus();
    }).catch(function (error) {
      ui.busy = false;
      ui.error = error.message || '密码更新失败';
      renderPanel();
    });
  }

  function handleSignOut() {
    confirmDialog({
      title: '退出登录？',
      body: '<p>退出后回到本机访客数据。云端数据不会删除，下次登录会重新拉取。</p>' +
        '<p class="mt-2 text-[10px] text-slate-400">如果还有未同步的修改，建议先点“立即同步”。</p>',
      confirmLabel: '退出登录',
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      gateway.signOut().catch(function () {
        // 网络失败时至少清掉本地会话，避免刷新后又登录
        return gateway.client.auth.signOut({ scope: 'local' });
      }).finally(function () {
        engine.detach('signed-out');
        ui.mode = 'main';
        ui.tab = 'signin';
        ui.recovery = false;
        ui.error = '';
        ui.message = '已退出登录';
        notice('已退出登录');
        renderPanel();
        renderStatus();
      });
    });
  }

  function handleConfigSave(form) {
    var url = trim(document.getElementById('configUrl').value).replace(/\/+$/, '');
    var key = trim(document.getElementById('configKey').value);
    if (!/^https?:\/\//.test(url)) { ui.error = 'Project URL 需要以 https:// 开头'; renderPanel(); return; }
    if (key.length < 20) { ui.error = 'key 看起来不完整'; renderPanel(); return; }
    try {
      window.localStorage.setItem('fandazi.cloud.override', JSON.stringify({ supabaseUrl: url, supabaseAnonKey: key }));
    } catch (error) {
      ui.error = '无法写入本机存储';
      renderPanel();
      return;
    }
    notice('配置已保存，正在重载…', 'success');
    setTimeout(function () { window.location.reload(); }, 500);
  }

  /* ------------------------------------------------------------------ */
  /* 冲突 / 迁移                                                        */
  /* ------------------------------------------------------------------ */
  function showConflict(payload) {
    var body = '<p>云端数据已被另一台设备更新，本机还有未同步修改。为避免覆盖，系统暂停了上传。</p>' +
      '<div class="mt-3 grid grid-cols-2 gap-2 text-[10px]">' +
        '<div class="rounded-xl bg-rose-50 p-2.5"><p class="font-bold text-rose-700">本机待上传</p><p class="mt-1 text-rose-600">菜 ' +
          payload.localCounts.dishes + ' / 记录 ' + payload.localCounts.records + '</p><p class="text-rose-500/80">基于 v' + payload.localVersion + '</p></div>' +
        '<div class="rounded-xl bg-blue-50 p-2.5"><p class="font-bold text-blue-700">云端最新</p><p class="mt-1 text-blue-600">菜 ' +
          payload.cloudCounts.dishes + ' / 记录 ' + payload.cloudCounts.records + '</p><p class="text-blue-500/80">v' + payload.cloudVersion + ' · ' + core.formatDateTime(new Date(payload.cloudUpdatedAt).getTime()) + '</p></div>' +
      '</div>' +
      '<p class="mt-3 text-[10px] leading-5 text-slate-400">选择任意一项前都会先自动备份。若不确定，可以先点“稍后处理”，再用“导出 JSON”保留本机数据。</p>';

    openDialog({
      title: '云端数据有更新',
      body: body,
      actions: [
        {
          label: '使用云端数据（本机修改先备份）',
          variant: 'primary',
          onClick: function () {
            engine.resolveConflict('cloud').then(function (result) {
              if (result.ok) notice('已切换到云端数据，本机修改已备份', 'success');
              else notice(result.error || '操作失败', 'error');
              renderPanel();
              renderStatus();
            });
          }
        },
        {
          label: '用本机覆盖云端（云端先备份）',
          variant: 'danger',
          onClick: function () {
            engine.resolveConflict('local').then(function (result) {
              if (result.ok) notice('已用本机数据覆盖云端', 'success');
              else notice(result.error || '上传失败，修改仍在本机', 'error');
              renderPanel();
              renderStatus();
            });
          }
        },
        { label: '稍后处理', onClick: function () { renderPanel(); } }
      ]
    });
  }

  function showMigration(payload) {
    openDialog({
      title: '发现本机旧数据',
      body: '<p>这台浏览器里有登录前的饭搭子数据：</p>' +
        '<p class="mt-2 rounded-xl bg-blue-50 px-3 py-2 text-[11px] font-bold text-blue-700">菜 ' + payload.counts.dishes + ' 道 · 历史记录 ' +
        payload.counts.records + ' 条 · 累计抽到 ' + payload.counts.picks + ' 次</p>' +
        '<p class="mt-2 text-[10px] leading-5 text-slate-400">云端目前没有这个账号的数据。建议上传，手机会自动看到同一份；上传前会自动备份，旧的本机数据不会被删除。</p>',
      actions: [
        {
          label: '上传到云端（推荐）',
          variant: 'primary',
          onClick: function () {
            engine.resolveMigration('import').then(function (result) {
              if (result.ok) {
                var counts = core.snapshotCounts(app.getSnapshot());
                notice('旧数据已上传：菜 ' + counts.dishes + ' 道 / 记录 ' + counts.records + ' 条', 'success');
              } else {
                notice(result.error || '上传失败，旧数据仍在本机', 'error');
              }
              renderPanel();
              renderStatus();
            });
          }
        },
        {
          label: '先用空白云端（旧数据保留本机）',
          onClick: function () {
            engine.resolveMigration('skip').then(function (result) {
              if (!result.ok) notice(result.error || '初始化失败', 'error');
              renderPanel();
              renderStatus();
            });
          }
        },
        { label: '稍后决定', onClick: function () { renderPanel(); } }
      ]
    });
  }

  /* ------------------------------------------------------------------ */
  /* 事件绑定                                                           */
  /* ------------------------------------------------------------------ */
  function onClick(event) {
    var button = event.target.closest('[data-action]');
    if (!button) return;
    var action = button.getAttribute('data-action');

    if (action === 'tab-signin' || action === 'tab-signup') {
      captureDraft();
      ui.tab = action === 'tab-signup' ? 'signup' : 'signin';
      ui.error = '';
      ui.message = '';
      renderPanel();
      return;
    }
    if (action === 'forgot') {
      captureDraft();
      ui.mode = 'forgot';
      ui.error = '';
      ui.message = '';
      renderPanel();
      return;
    }
    if (action === 'back-signin') {
      ui.mode = 'main';
      ui.error = '';
      renderPanel();
      return;
    }
    if (action === 'dismiss-verify') {
      ui.awaitingVerify = '';
      ui.message = '请用刚验证的邮箱登录';
      ui.tab = 'signin';
      renderPanel();
      return;
    }
    if (action === 'resend-verify') {
      if (resendDisabled()) return;
      var email = trim(ui.awaitingVerify || info().email);
      if (!email) { notice('请先填写邮箱', 'error'); return; }
      ui.resendAt = Date.now() + 60000;
      gateway.resendConfirmation(email, config.siteUrl).then(function () {
        notice('验证邮件已重发', 'success');
        renderPanel();
      }).catch(function (error) {
        notice(error.message || '发送失败', 'error');
        renderPanel();
      });
      return;
    }
    if (action === 'sync-now') {
      if (ui.busy) return;
      ui.busy = true;
      button.textContent = '同步中…';
      engine.syncNow().then(function (result) {
        ui.busy = false;
        if (!result.ok && result.error) notice(result.error, 'error');
        else if (!result.ok && engine.getInfo().conflict) notice('检测到冲突，请按提示处理', 'error');
        else notice('已与云端同步', 'success');
        renderPanel();
        renderStatus();
      });
      return;
    }
    if (action === 'show-conflict') {
      if (engine.getInfo().conflict) {
        engine.syncNow(); // 触发 onConflict 回调
      } else {
        renderPanel();
      }
      return;
    }
    if (action === 'export') { doExport(); return; }
    if (action === 'import') { els.importFileInput.click(); return; }
    if (action === 'upload-legacy') {
      var legacy = engine.readLegacy();
      if (!legacy.hadData) { notice('本机没有旧数据', 'error'); return; }
      confirmDialog({
        title: '上传本机旧数据？',
        body: '<p>将把本机访客数据（菜 ' + legacy.counts.dishes + ' 道 / 记录 ' + legacy.counts.records + ' 条）上传到当前账号。</p>' +
          '<p class="mt-2 text-[10px] text-rose-500">这会覆盖当前账号的云端数据；上传前会自动备份，若云端已变化会先提示冲突。</p>',
        confirmLabel: '上传',
        danger: true
      }).then(function (ok) {
        if (!ok) return;
        engine.uploadLegacySnapshot().then(function (result) {
          if (result.ok) notice('本机旧数据已上传', 'success');
          else notice(result.error || '上传失败', 'error');
          renderPanel();
          renderStatus();
        });
      });
      return;
    }
    if (action === 'restore-backup') {
      var id = button.getAttribute('data-backup-id');
      var backup = engine.getBackup(id);
      if (!backup) { notice('备份不存在', 'error'); return; }
      confirmDialog({
        title: '恢复这份备份？',
        body: '<p>' + core.formatDateTime(backup.at) + ' · 菜 ' + backup.counts.dishes + ' 道 / 记录 ' + backup.counts.records + ' 条。</p>' +
          '<p class="mt-2 text-[10px] text-slate-400">当前数据会先自动备份；登录状态下恢复后会同步到云端。</p>',
        confirmLabel: '恢复'
      }).then(function (ok) {
        if (!ok) return;
        var result = engine.restoreBackup(id);
        if (!result.ok) { notice(result.error || '恢复失败', 'error'); return; }
        var diff = core.diffImport(backup.snapshot, app.getSnapshot());
        if (!diff.ok) {
          notice('恢复后校验不一致：' + diff.problems[0], 'error');
        } else {
          notice('已恢复并校验通过', 'success');
        }
        renderPanel();
        renderStatus();
      });
      return;
    }
    if (action === 'download-backup') {
      var backupId = button.getAttribute('data-backup-id');
      var entry = engine.getBackup(backupId);
      if (!entry) { notice('备份不存在', 'error'); return; }
      var payload = core.buildExport(entry.snapshot, {
        userId: entry.userId,
        userEmail: entry.email,
        lastSyncedAt: new Date(entry.at).toISOString(),
        origin: window.location.origin,
        deviceId: engine.deviceId
      });
      download('fandazi-backup-' + stamp() + '.json', JSON.stringify(payload, null, 2));
      notice('备份已下载', 'success');
      return;
    }
    if (action === 'signout') { handleSignOut(); return; }
    if (action === 'clear-config') {
      confirmDialog({
        title: '清除临时连接配置？',
        body: '<p>将删除本浏览器保存的 Supabase URL 与 key，并恢复到 config.js 的默认配置。</p>',
        confirmLabel: '清除并重载',
        danger: true
      }).then(function (ok) {
        if (!ok) return;
        try { window.localStorage.removeItem('fandazi.cloud.override'); } catch (error) { /* ignore */ }
        window.location.reload();
      });
      return;
    }
  }

  function onSubmit(event) {
    var form = event.target;
    if (!form || !form.id) return;
    event.preventDefault();
    if (form.id === 'authForm') handleAuthSubmit(form);
    else if (form.id === 'forgotForm') handleForgotSubmit(form);
    else if (form.id === 'changePasswordForm') handlePasswordUpdate(form, false);
    else if (form.id === 'recoveryForm') handlePasswordUpdate(form, true);
    else if (form.id === 'configForm') handleConfigSave(form);
  }

  function bind() {
    document.querySelectorAll('[data-account-open]').forEach(function (button) {
      button.addEventListener('click', openPanel);
    });
    if (els.syncStatusBtn) els.syncStatusBtn.addEventListener('click', openPanel);
    if (els.accountCloseBtn) els.accountCloseBtn.addEventListener('click', closePanel);
    if (els.accountOverlay) {
      els.accountOverlay.addEventListener('click', function (event) {
        if (event.target === els.accountOverlay) closePanel();
      });
    }
    if (els.accountBody) {
      els.accountBody.addEventListener('click', onClick);
      els.accountBody.addEventListener('submit', onSubmit);
    }
    if (els.dialogActions) {
      els.dialogActions.addEventListener('click', function (event) {
        var button = event.target.closest('[data-dialog-index]');
        if (!button) return;
        var action = dialogActions[Number(button.getAttribute('data-dialog-index'))];
        if (!action) return;
        if (button.disabled) return;
        Array.from(els.dialogActions.querySelectorAll('button')).forEach(function (item) { item.disabled = true; });
        var result = action.onClick();
        if (result && typeof result.then === 'function') {
          result.finally(function () { closeDialog(); });
        } else if (result !== false) {
          closeDialog();
        } else {
          Array.from(els.dialogActions.querySelectorAll('button')).forEach(function (item) { item.disabled = false; });
        }
      });
    }
    if (els.importFileInput) {
      els.importFileInput.addEventListener('change', function () {
        var file = els.importFileInput.files && els.importFileInput.files[0];
        els.importFileInput.value = '';
        handleImportFile(file);
      });
    }
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (els.dialogOverlay && !els.dialogOverlay.classList.contains('hidden')) {
        closeDialog();
      } else if (ui.open) {
        closePanel();
      }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (app.getScreen() === 'setup') return;
      if (engine) engine.maybePullOnFocus();
    });
    window.addEventListener('online', function () {
      if (engine) engine.setOnline(true);
    });
    window.addEventListener('offline', function () {
      if (engine) engine.setOnline(false);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 启动                                                               */
  /* ------------------------------------------------------------------ */
  function boot() {
    bind();

    var canUseCloud = config.isConfigured();
    if (canUseCloud && !window.supabase) {
      notice('Supabase SDK 未加载，已退回本机模式', 'error');
      canUseCloud = false;
    }

    if (canUseCloud) {
      try {
        var client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            flowType: 'implicit'
          }
        });
        gateway = cloudLib.createGateway({
          client: client,
          url: config.supabaseUrl,
          key: config.supabaseAnonKey,
          table: config.table,
          requestTimeoutMs: config.requestTimeoutMs
        });
      } catch (error) {
        console.error('[饭搭子] Supabase 初始化失败', error);
        gateway = null;
        notice('Supabase 初始化失败：' + (error.message || error), 'error');
      }
    }

    engine = syncLib.createSyncEngine({
      app: app,
      gateway: gateway,
      config: config,
      onState: renderStatus,
      onConflict: showConflict,
      onMigration: showMigration,
      onNotice: function (payload) {
        if (payload && payload.message) notice(payload.message, payload.type === 'error' ? 'error' : payload.type);
      }
    });

    window.FandaziStoreChanged = function () {
      engine.onLocalChange();
    };

    if (engine) engine.startPolling();
    renderStatus();

    if (gateway) {
      unsubscribeAuth = gateway.onAuthChange(function (event, session) {
        if (event === 'PASSWORD_RECOVERY') {
          ui.recovery = true;
          openPanel();
          return;
        }
        if (event === 'SIGNED_OUT') {
          if (engine.getInfo().userId) engine.detach('signed-out');
          renderStatus();
          if (ui.open) renderPanel();
          return;
        }
        if (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED')) {
          if (event === 'TOKEN_REFRESHED' && engine.getInfo().userId === session.user.id) {
            renderStatus();
            return;
          }
          engine.attachSession(session);
          if (ui.open) renderPanel();
        }
      });

      gateway.getSession().then(function (session) {
        if (session) engine.attachSession(session);
        else {
          engine.detach('signed-out');
          renderStatus();
        }
      }).catch(function () {
        renderStatus();
      });
    } else {
      renderStatus();
    }

    // 恢复链接：URL 里带 type=recovery 时直接打开设置新密码
    if (/type=recovery/.test(window.location.hash) || /[?&]type=recovery/.test(window.location.search)) {
      ui.recovery = true;
      openPanel();
    }

    window.FandaziCloudUI = {
      open: openPanel,
      close: closePanel,
      engine: function () { return engine; },
      gateway: function () { return gateway; },
      exportPayload: exportPayload,
      importFile: handleImportFile,
      refreshStatus: renderStatus
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
