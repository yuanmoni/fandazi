/*!
 * 饭搭子 · Supabase 网关（cloud.js）
 * ------------------------------------------------------------
 * 只做两件事：
 *   1. 包装 Supabase Auth（注册/登录/退出/找回/改密/重发验证）
 *   2. 读写 public.fandazi_data（单行 JSONB + 乐观锁 version）
 * 页面只使用 anon/publishable key；service_role 永远不出现在前端。
 */
(function (root) {
  'use strict';

  var TABLE_COLUMNS = 'user_id,data,version,device_id,updated_at,created_at,schema_version';

  function classifyError(error) {
    var message = '';
    var code = '';
    if (error) {
      message = String(error.message || error.error_description || error.msg || error);
      code = String(error.code || error.status || '');
    }
    var lower = message.toLowerCase();

    if (/failed to fetch|fetch failed|networkerror|load failed|network request failed|timeout|timed out|econn|enotfound|abort/i.test(message)) {
      return { kind: 'network', code: code, message: message, hint: '网络不可用或无法访问 Supabase，修改已保存在本机，联网后会自动重试。' };
    }
    if (/invalid api key|no api key|jwt|invalid claim|token.*expired|not authenticated|session.*missing/i.test(message) || code === '401') {
      return { kind: 'auth', code: code, message: message, hint: '登录状态已失效，请重新登录。' };
    }
    if (/row-level security|permission denied|insufficient privilege|42501|violates row-level/i.test(message) || code === '403') {
      return { kind: 'permission', code: code, message: message, hint: '数据库权限拒绝：确认已执行 schema.sql，且登录用户与 user_id 一致。' };
    }
    if (/could not find the table|does not exist|pgrst205|42p01|schema cache/i.test(message) || code === 'PGRST205' || code === '42P01') {
      return { kind: 'missing-table', code: code, message: message, hint: '云端还没有 fandazi_data 表：去 Supabase SQL Editor 执行 supabase/schema.sql。' };
    }
    if (/duplicate key|23505|already exists/i.test(message) || code === '23505') {
      return { kind: 'conflict', code: code, message: message, hint: '云端已存在该用户的数据行。' };
    }
    if (/violates check constraint|invalid input syntax|22p02|23514/i.test(message)) {
      return { kind: 'invalid', code: code, message: message, hint: '写入的数据不符合数据库约束。' };
    }
    return { kind: 'unknown', code: code, message: message || '未知错误', hint: '同步失败，稍后重试；修改已保存在本机。' };
  }

  function mapAuthError(error) {
    var message = String((error && (error.message || error.error_description)) || error || '');
    if (/Invalid login credentials/i.test(message)) return '邮箱或密码不正确';
    if (/Email not confirmed/i.test(message)) return '邮箱还没有验证，请先点开验证邮件里的链接';
    if (/User already registered|already been registered/i.test(message)) return '这个邮箱已经注册过了，直接登录即可';
    if (/Password should be at least|Password is too short/i.test(message)) return '密码太短，至少 6 位';
    if (/Invalid email|Unable to validate email/i.test(message)) return '邮箱格式不正确';
    if (/For security purposes|rate limit|too many requests|over_email_send_rate_limit/i.test(message)) return '操作太频繁，请稍后再试';
    if (/Signups not allowed|signup is disabled/i.test(message)) return '当前项目已关闭邮箱注册，请在 Supabase Auth 设置中开启';
    if (/Email logins are disabled/i.test(message)) return '当前项目未开启邮箱密码登录';
    if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return '连不上 Supabase，请检查网络或项目 URL';
    if (/Invalid API key|No API key/i.test(message)) return 'anon/publishable key 不正确，请检查 config.js';
    if (/Auth session missing/i.test(message)) return '登录状态已失效，请重新登录';
    return message || '操作失败，请稍后重试';
  }

  function withTimeout(promise, ms, label) {
    if (!ms) return promise;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject(new Error((label || '请求') + '超时，请检查网络'));
      }, ms);
      promise.then(function (value) {
        clearTimeout(timer);
        resolve(value);
      }, function (error) {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  function createGateway(options) {
    var config = options || {};
    var client = config.client;
    var table = config.table || 'fandazi_data';
    var timeout = Number(config.requestTimeoutMs) || 20000;

    if (!client) throw new Error('Supabase client 未初始化');

    function currentUser() {
      return client.auth.getUser().then(function (result) {
        return result && result.data ? result.data.user : null;
      });
    }

    function authResult(result, fallbackMessage) {
      if (result && result.error) {
        var err = new Error(mapAuthError(result.error));
        err.cause = result.error;
        err.kind = 'auth';
        throw err;
      }
      return result ? result.data : null;
    }

    /** 注册；若项目开启邮箱验证，session 为 null。 */
    function signUp(email, password, redirectTo) {
      return withTimeout(client.auth.signUp({
        email: email,
        password: password,
        options: { emailRedirectTo: redirectTo }
      }), timeout, '注册').then(function (result) {
        return authResult(result, '注册失败');
      });
    }

    function signIn(email, password) {
      return withTimeout(client.auth.signInWithPassword({
        email: email,
        password: password
      }), timeout, '登录').then(function (result) {
        return authResult(result, '登录失败');
      });
    }

    function signOut() {
      // 只退出当前设备，避免把手机等其他设备的会话一起注销
      return withTimeout(client.auth.signOut({ scope: 'local' }), timeout, '退出').then(function (result) {
        if (result && result.error) {
          var err = new Error(mapAuthError(result.error));
          err.kind = 'auth';
          throw err;
        }
        return true;
      });
    }

    function resetPassword(email, redirectTo) {
      return withTimeout(client.auth.resetPasswordForEmail(email, { redirectTo: redirectTo }), timeout, '发送重置邮件')
        .then(function (result) {
          if (result && result.error) {
            var err = new Error(mapAuthError(result.error));
            err.kind = 'auth';
            throw err;
          }
          return true;
        });
    }

    function updatePassword(password) {
      return withTimeout(client.auth.updateUser({ password: password }), timeout, '修改密码')
        .then(function (result) {
          return authResult(result, '修改密码失败');
        });
    }

    function resendConfirmation(email, redirectTo) {
      return withTimeout(client.auth.resend({
        type: 'signup',
        email: email,
        options: { emailRedirectTo: redirectTo }
      }), timeout, '重发验证邮件').then(function (result) {
        if (result && result.error) {
          var err = new Error(mapAuthError(result.error));
          err.kind = 'auth';
          throw err;
        }
        return true;
      });
    }

    function getSession() {
      return client.auth.getSession().then(function (result) {
        return result && result.data ? result.data.session : null;
      });
    }

    function onAuthChange(callback) {
      var subscription = client.auth.onAuthStateChange(function (event, session) {
        callback(event, session);
      });
      return function unsubscribe() {
        try {
          if (subscription && subscription.data && subscription.data.subscription) {
            subscription.data.subscription.unsubscribe();
          }
        } catch (error) {
          /* ignore */
        }
      };
    }

    function rowError(result) {
      if (!result || !result.error) return null;
      var classified = classifyError(result.error);
      var err = new Error(classified.message);
      err.kind = classified.kind;
      err.code = classified.code;
      err.hint = classified.hint;
      err.cause = result.error;
      return err;
    }

    function fetchRow(userId) {
      var query = client.from(table)
        .select(TABLE_COLUMNS)
        .eq('user_id', userId)
        .limit(1);

      return withTimeout(query, timeout, '读取云端数据').then(function (result) {
        var err = rowError(result);
        if (err) throw err;
        var rows = Array.isArray(result.data) ? result.data : [];
        return rows.length > 0 ? rows[0] : null;
      });
    }

    function createRow(userId, snapshot, deviceId) {
      var payload = {
        user_id: userId,
        data: snapshot,
        device_id: deviceId || null,
        schema_version: 1
      };
      var query = client.from(table)
        .insert(payload)
        .select(TABLE_COLUMNS);

      return withTimeout(query, timeout, '初始化云端数据').then(function (result) {
        var err = rowError(result);
        if (err) throw err;
        var rows = Array.isArray(result.data) ? result.data : [];
        return rows[0] || null;
      });
    }

    /**
     * 乐观锁更新：只有云端 version 仍等于 baseVersion 时才写入。
     * 返回 null 表示版本已被其他设备推进（冲突）。
     */
    function updateRow(userId, snapshot, baseVersion, deviceId) {
      var query = client.from(table)
        .update({
          data: snapshot,
          device_id: deviceId || null,
          schema_version: 1
        })
        .eq('user_id', userId)
        .eq('version', baseVersion)
        .select(TABLE_COLUMNS);

      return withTimeout(query, timeout, '上传数据').then(function (result) {
        var err = rowError(result);
        if (err) throw err;
        var rows = Array.isArray(result.data) ? result.data : [];
        return rows.length > 0 ? rows[0] : null;
      });
    }

    function deleteRow(userId) {
      var query = client.from(table).delete().eq('user_id', userId);
      return withTimeout(query, timeout, '删除云端数据').then(function (result) {
        var err = rowError(result);
        if (err) throw err;
        return true;
      });
    }

    /** 用户点击“测试连接”时使用：不需要登录，验证 URL + key 是否可用。 */
    function ping() {
      var url = String(config.url || '').replace(/\/+$/, '') + '/auth/v1/health';
      return fetch(url, {
        headers: {
          apikey: config.key,
          Authorization: 'Bearer ' + config.key
        },
        cache: 'no-store'
      }).then(function (response) {
        if (response.ok) return true;
        return response.text().then(function (text) {
          throw new Error('HTTP ' + response.status + '：' + (text || '连接失败'));
        });
      });
    }

    return {
      client: client,
      signUp: signUp,
      signIn: signIn,
      signOut: signOut,
      resetPassword: resetPassword,
      updatePassword: updatePassword,
      resendConfirmation: resendConfirmation,
      getSession: getSession,
      onAuthChange: onAuthChange,
      currentUser: currentUser,
      fetchRow: fetchRow,
      createRow: createRow,
      updateRow: updateRow,
      deleteRow: deleteRow,
      ping: ping,
      classifyError: classifyError,
      mapAuthError: mapAuthError
    };
  }

  root.FandaziCloud = {
    createGateway: createGateway,
    classifyError: classifyError,
    mapAuthError: mapAuthError,
    withTimeout: withTimeout
  };
})(window);
