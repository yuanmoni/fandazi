/*!
 * 饭搭子 · 部署配置（config.js）
 * ------------------------------------------------------------
 * 只需要改下面两项：
 *   1. supabaseUrl     Supabase 项目 URL（Project Settings → API → Project URL）
 *   2. supabaseAnonKey anon public key / publishable key（可公开，绝不能填 service_role）
 *
 * 留空也能运行：网站进入“仅本机”模式，账号按钮会提示尚未配置。
 * 也支持在浏览器控制台临时覆盖（便于测试，不会进入代码仓库）：
 *   localStorage.setItem('fandazi.cloud.override',
 *     JSON.stringify({ supabaseUrl: 'https://xxx.supabase.co', supabaseAnonKey: 'sb_publishable_xxx' }))
 */
(function () {
  'use strict';

  var defaults = {
    supabaseUrl: 'https://rszrghdtyuxrbdcmohaj.supabase.co',
    supabaseAnonKey: 'sb_publishable_ef_TvoSPlco7hX7JMIFzIQ_ePS_Ntti',
    // 邮箱验证 / 找回密码的跳转地址
    // 注意：fandazi.yyy 目前无法解析 DNS；正式上线请改成可访问的 HTTPS 域名，
    // 并把同一地址加入 Supabase Authentication → URL Configuration → Redirect URLs。
    siteUrl: 'http://fandazi.yyy',
    table: 'fandazi_data',
    // 是否允许未登录继续使用本地模式
    allowGuest: true,
    // 0 = 只在登录、刷新、窗口重新可见、手动点击时同步（阶段一默认）
    pollIntervalMs: 0,
    requestTimeoutMs: 20000
  };

  var override = null;
  try {
    override = JSON.parse(window.localStorage.getItem('fandazi.cloud.override') || 'null');
  } catch (error) {
    override = null;
  }

  var config = Object.assign({}, defaults, window.__FANDAZI_CONFIG__ || {}, override || {});

  config.supabaseUrl = String(config.supabaseUrl || '').trim().replace(/\/+$/, '');
  config.supabaseAnonKey = String(config.supabaseAnonKey || '').trim();
  if (!config.siteUrl) {
    var path = window.location.pathname.replace(/index\.html?$/i, '');
    if (!/\/$/.test(path)) path = path.replace(/[^/]*$/, '');
    config.siteUrl = window.location.origin + path;
  }

  config.isConfigured = function () {
    return Boolean(config.supabaseUrl && config.supabaseAnonKey);
  };
  config.storageKey = 'fandazi.cloud.config';

  window.FANDAZI_CONFIG = config;
})();
