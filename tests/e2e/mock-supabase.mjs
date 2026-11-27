/**
 * 浏览器 E2E 用的 Supabase 模拟后端。
 * 只实现本项目用到的 Auth + PostgREST 端点，并模拟 RLS、版本触发器与断网。
 * 通过 Playwright route 拦截，不产生真实网络请求。
 */
import { randomUUID } from 'node:crypto';

export function createMockSupabase(options = {}) {
  const state = {
    users: new Map(), // email -> { id, email, password, confirmed, createdAt }
    sessions: new Map(), // access_token -> userId
    rows: new Map(), // userId -> row
    network: { fail: false },
    autoConfirm: Boolean(options.autoConfirm),
    requests: [],
    signupCount: 0,
    loginCount: 0,
    errorLog: []
  };

  function publicUser(user) {
    return {
      id: user.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: user.email,
      email_confirmed_at: user.confirmed ? new Date(user.createdAt).toISOString() : null,
      confirmed_at: user.confirmed ? new Date(user.createdAt).toISOString() : null,
      phone: '',
      last_sign_in_at: new Date().toISOString(),
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      identities: [],
      created_at: new Date(user.createdAt).toISOString(),
      updated_at: new Date().toISOString()
    };
  }

  function issueSession(user) {
    const accessToken = 'mock-access-' + randomUUID();
    const refreshToken = 'mock-refresh-' + randomUUID();
    state.sessions.set(accessToken, user.id);
    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: refreshToken,
      user: publicUser(user)
    };
  }

  function authUser(request) {
    const header = request.headers().authorization || '';
    const token = header.replace(/^Bearer\s+/i, '');
    const uid = state.sessions.get(token);
    if (!uid) return null;
    for (const user of state.users.values()) {
      if (user.id === uid) return user;
    }
    return null;
  }

  function json(route, status, body, extraHeaders = {}) {
    return route.fulfill({
      status,
      headers: Object.assign({
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS'
      }, extraHeaders),
      body: body === undefined ? '' : JSON.stringify(body)
    });
  }

  function authError(route, status, message, code) {
    return json(route, status, {
      code: status,
      error_code: code || 'mock_error',
      msg: message,
      message,
      error_description: message
    });
  }

  function parseBody(request) {
    try {
      return request.postDataJSON();
    } catch (error) {
      try {
        return JSON.parse(request.postData() || '{}');
      } catch (inner) {
        return {};
      }
    }
  }

  function findUserByEmail(email) {
    return state.users.get(String(email || '').toLowerCase()) || null;
  }

  async function handleAuth(route, url, request, subPath) {
    if (request.method() === 'OPTIONS') return json(route, 204, undefined);

    if (subPath === '/auth/v1/signup' && request.method() === 'POST') {
      const body = parseBody(request);
      const email = String(body.email || '').toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) return authError(route, 400, 'Email and password are required', 'validation_failed');
      if (findUserByEmail(email)) return authError(route, 400, 'User already registered', 'user_already_exists');

      const user = {
        id: randomUUID(),
        email,
        password,
        confirmed: state.autoConfirm,
        createdAt: Date.now()
      };
      state.users.set(email, user);
      state.signupCount += 1;

      if (user.confirmed) return json(route, 200, issueSession(user));
      return json(route, 200, { user: publicUser(user), session: null });
    }

    if (subPath === '/auth/v1/token' && request.method() === 'POST') {
      const grantType = url.searchParams.get('grant_type');
      const body = parseBody(request);

      if (grantType === 'refresh_token') {
        const uid = state.sessions.get(String(body.refresh_token || ''));
        if (!uid) return authError(route, 400, 'Invalid Refresh Token', 'refresh_token_not_found');
        const user = Array.from(state.users.values()).find((item) => item.id === uid);
        return user ? json(route, 200, issueSession(user)) : authError(route, 400, 'User not found');
      }

      const email = String(body.email || '').toLowerCase();
      const user = findUserByEmail(email);
      state.loginCount += 1;
      if (!user || user.password !== String(body.password || '')) {
        return authError(route, 400, 'Invalid login credentials', 'invalid_credentials');
      }
      if (!user.confirmed) return authError(route, 400, 'Email not confirmed', 'email_not_confirmed');
      return json(route, 200, issueSession(user));
    }

    if (subPath === '/auth/v1/user' && request.method() === 'GET') {
      const user = authUser(request);
      if (!user) return authError(route, 401, 'Invalid JWT', 'invalid_jwt');
      return json(route, 200, publicUser(user));
    }

    if (subPath === '/auth/v1/user' && request.method() === 'PUT') {
      const user = authUser(request);
      if (!user) return authError(route, 401, 'Invalid JWT', 'invalid_jwt');
      const body = parseBody(request);
      if (body.password) user.password = String(body.password);
      return json(route, 200, publicUser(user));
    }

    if (subPath === '/auth/v1/logout') {
      const header = request.headers().authorization || '';
      state.sessions.delete(header.replace(/^Bearer\s+/i, ''));
      return json(route, 204, undefined);
    }

    if (subPath === '/auth/v1/recover' || subPath === '/auth/v1/resend') {
      return json(route, 200, {});
    }

    if (subPath === '/auth/v1/health') {
      return json(route, 200, { version: 'mock', name: 'mock-supabase' });
    }

    return json(route, 404, { message: 'mock auth endpoint not found: ' + subPath });
  }

  async function handleRest(route, url, request) {
    const user = authUser(request);
    if (!user) return authError(route, 401, 'Invalid JWT', 'invalid_jwt');

    if (request.method() === 'OPTIONS') return json(route, 204, undefined);
    const restPath = url.pathname.replace(/^\/mock-supabase/, '');
    if (restPath.indexOf('/rest/v1/fandazi_data') !== 0) {
      return json(route, 404, { message: 'mock table not found' });
    }

    const ownRow = state.rows.get(user.id) || null;

    if (request.method() === 'GET') {
      return json(route, 200, ownRow ? [ownRow] : []);
    }

    if (request.method() === 'POST') {
      if (ownRow) {
        return json(route, 409, {
          code: '23505',
          message: 'duplicate key value violates unique constraint "fandazi_data_pkey"'
        });
      }
      const body = parseBody(request);
      // 模拟 RLS：user_id 必须是当前登录用户
      if (body.user_id && body.user_id !== user.id) {
        return json(route, 403, {
          code: '42501',
          message: 'new row violates row-level security policy for table "fandazi_data"'
        });
      }
      const now = new Date().toISOString();
      const row = {
        user_id: user.id,
        data: body.data || {},
        version: 1,
        schema_version: 1,
        device_id: body.device_id || null,
        created_at: now,
        updated_at: now
      };
      state.rows.set(user.id, row);
      return json(route, 201, [row]);
    }

    if (request.method() === 'PATCH') {
      if (!ownRow) return json(route, 200, []);
      const versionFilter = url.searchParams.get('version');
      const expected = versionFilter && versionFilter.startsWith('eq.')
        ? Number(versionFilter.slice(3))
        : null;
      if (expected !== null && expected !== Number(ownRow.version)) {
        return json(route, 200, []);
      }
      const body = parseBody(request);
      // 模拟触发器：version 只能 +1，user_id 不可改
      const updated = Object.assign({}, ownRow, {
        data: body.data === undefined ? ownRow.data : body.data,
        device_id: body.device_id === undefined ? ownRow.device_id : body.device_id,
        schema_version: body.schema_version === undefined ? ownRow.schema_version : body.schema_version,
        version: Number(ownRow.version) + 1,
        updated_at: new Date().toISOString()
      });
      state.rows.set(user.id, updated);
      return json(route, 200, [updated]);
    }

    if (request.method() === 'DELETE') {
      state.rows.delete(user.id);
      return json(route, 204, undefined);
    }

    return json(route, 405, { message: 'method not allowed' });
  }

  async function handler(route) {
    const request = route.request();
    const url = new URL(request.url());
    const subPath = url.pathname.replace(/^\/mock-supabase/, '');
    state.requests.push({
      method: request.method(),
      path: subPath,
      at: Date.now()
    });

    if (state.network.fail) {
      return route.abort('failed');
    }

    try {
      if (subPath.startsWith('/auth/v1/')) return await handleAuth(route, url, request, subPath);
      if (subPath.startsWith('/rest/v1/')) return await handleRest(route, url, request);
      return json(route, 404, { message: 'not found' });
    } catch (error) {
      state.errorLog.push(String(error && error.stack ? error.stack : error));
      return json(route, 500, { message: String(error && error.message ? error.message : error) });
    }
  }

  return {
    state,
    handler,
    confirmUser(email) {
      const user = findUserByEmail(email);
      if (!user) throw new Error('mock 用户不存在：' + email);
      user.confirmed = true;
      return user;
    },
    user(email) {
      return findUserByEmail(email);
    },
    row(email) {
      const user = findUserByEmail(email);
      return user ? state.rows.get(user.id) || null : null;
    },
    rowByUserId(uid) {
      return state.rows.get(uid) || null;
    },
    setRowData(email, data, options = {}) {
      const user = findUserByEmail(email);
      if (!user) throw new Error('mock 用户不存在：' + email);
      const existing = state.rows.get(user.id);
      const now = new Date().toISOString();
      const row = {
        user_id: user.id,
        data,
        version: options.version !== undefined ? options.version : (existing ? Number(existing.version) + 1 : 1),
        schema_version: 1,
        device_id: options.deviceId || 'other-device',
        created_at: existing ? existing.created_at : now,
        updated_at: now
      };
      state.rows.set(user.id, row);
      return row;
    },
    failNetwork(value) {
      state.network.fail = Boolean(value);
    },
    resetCounters() {
      state.requests.length = 0;
      state.errorLog.length = 0;
    }
  };
}
