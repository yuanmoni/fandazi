/**
 * 数据库 RLS 实测：用 PGlite（PostgreSQL WASM）执行 supabase/schema.sql，
 * 模拟两个 authenticated 用户 + anon，验证四类策略、版本触发器与越权防护。
 *
 * 用法：node tests/db/rls.test.mjs
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const schema = readFileSync(new URL('../../supabase/schema.sql', import.meta.url), 'utf8');

const bootstrap = `
create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key,
  email text unique
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid
$$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;

grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
`;

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log('  ✔ ' + name);
  } else {
    failed += 1;
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log('  ✖ ' + name + (detail ? ' — ' + detail : ''));
  }
}

async function expectError(name, promise, pattern) {
  try {
    await promise;
    check(name, false, '预期报错但没有报错');
  } catch (error) {
    const message = String(error.message || error);
    check(name, pattern.test(message), message);
  }
}

const db = new PGlite();
await db.exec(bootstrap);
await db.exec(schema);

console.log('\n[1] 结构自检');
const tableInfo = await db.query(`
  select relrowsecurity as rls_enabled, relforcerowsecurity as rls_forced
  from pg_class where oid = 'public.fandazi_data'::regclass
`);
check('表存在且启用 RLS', tableInfo.rows[0]?.rls_enabled === true);
check('RLS 为 FORCE（表 owner 也不能绕过）', tableInfo.rows[0]?.rls_forced === true);

const policies = await db.query(`
  select policyname, cmd from pg_policies
  where schemaname = 'public' and tablename = 'fandazi_data'
  order by cmd
`);
const commands = policies.rows.map((row) => row.cmd).sort();
check('SELECT / INSERT / UPDATE / DELETE 四条策略齐备', commands.join(',') === 'DELETE,INSERT,SELECT,UPDATE', commands.join(','));

const grants = await db.query(`
  select privilege_type, grantee from information_schema.role_table_grants
  where table_schema = 'public' and table_name = 'fandazi_data'
`);
const anonGrants = grants.rows.filter((row) => row.grantee === 'anon');
const authGrants = grants.rows.filter((row) => row.grantee === 'authenticated').map((row) => row.privilege_type).sort();
check('anon 没有任何表权限', anonGrants.length === 0, JSON.stringify(anonGrants));
check('authenticated 获得四类 DML', authGrants.join(',') === 'DELETE,INSERT,SELECT,UPDATE', authGrants.join(','));

console.log('\n[2] 准备两个 Auth 用户');
await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [
  USER_A, 'a@example.com', USER_B, 'b@example.com'
]);

async function asUser(id) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id, role: 'authenticated' })]);
  await db.exec('set role authenticated');
}

async function asAnon() {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', $1, false)", ['{"role":"anon"}']);
  await db.exec('set role anon');
}

async function asPostgres() {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', '', false)");
}

console.log('\n[3] INSERT：只能写自己的 user_id');
await asUser(USER_A);

// 先测伪造：把 user_id 写成 B，触发器应改回 A（此时 A 还没有行，插入会成功）
const spoof = await db.query(`
  insert into public.fandazi_data (user_id, data, device_id)
  values ($1, '{"schema":1,"dishes":[],"stats":{},"history":[]}', 'forged')
  returning user_id
`, [USER_B]);
check('A 伪造 B 的 user_id 时被触发器改回 A', spoof.rows[0].user_id === USER_A, spoof.rows[0].user_id);
await db.query("delete from public.fandazi_data where device_id = 'forged'");

const inserted = await db.query(`
  insert into public.fandazi_data (user_id, data, device_id)
  values ($1, '{"schema":1,"dishes":[{"id":"d1","name":"卤肉拌饭","price":12,"category":"rice","kind":"staple"}],"stats":{},"history":[]}', 'device-a')
  returning user_id, version, data
`, [USER_A]);
check('A 插入自己数据成功', inserted.rows.length === 1);
check('version 初始为 1', Number(inserted.rows[0].version) === 1);

await asUser(USER_B);
await db.query(`
  insert into public.fandazi_data (user_id, data, device_id)
  values ($1, '{"schema":1,"dishes":[{"id":"d2","name":"兰州拉面","price":15,"category":"noodle","kind":"staple"}],"stats":{},"history":[]}', 'device-b')
`, [USER_B]);

console.log('\n[4] SELECT：只能读自己的行');
await asUser(USER_A);
const aRows = await db.query('select user_id from public.fandazi_data');
check('A 只看到 1 行', aRows.rows.length === 1);
check('A 看到的不是 B', aRows.rows[0].user_id === USER_A);

await asUser(USER_B);
const bRows = await db.query('select user_id from public.fandazi_data');
check('B 只看到 1 行且为自己', bRows.rows.length === 1 && bRows.rows[0].user_id === USER_B);

console.log('\n[5] UPDATE：不能改别人的行');
await asUser(USER_A);
const updateB = await db.query(`
  update public.fandazi_data set data = '{"schema":1,"dishes":[],"stats":{},"history":[]}'
  where user_id = $1 returning user_id
`, [USER_B]);
check('A 更新 B 的行影响 0 行', updateB.rows.length === 0);

const updateOwn = await db.query(`
  update public.fandazi_data set data = '{"schema":1,"dishes":[{"id":"d1","name":"卤肉拌饭","price":13,"category":"rice","kind":"staple"}],"stats":{},"history":[]}'
  where user_id = $1 returning user_id, version
`, [USER_A]);
check('A 更新自己的行成功', updateOwn.rows.length === 1);
check('version 自动 +1', Number(updateOwn.rows[0].version) === 2);

const forgeVersion = await db.query(`
  update public.fandazi_data set version = 999, data = data
  where user_id = $1 returning version
`, [USER_A]);
check('客户端伪造 version=999 被忽略（仍为 3）', Number(forgeVersion.rows[0].version) === 3, String(forgeVersion.rows[0].version));

const moveOwner = await db.query(`
  update public.fandazi_data set user_id = $2
  where user_id = $1 returning user_id
`, [USER_A, USER_B]);
check('UPDATE 无法把行转让给 B', moveOwner.rows[0].user_id === USER_A);

console.log('\n[6] 乐观锁：旧版本条件更新不会命中');
await asUser(USER_B);
const stale = await db.query(`
  update public.fandazi_data set data = '{"schema":1,"dishes":[],"stats":{},"history":[]}'
  where user_id = $1 and version = 0 returning version
`, [USER_B]);
check('用过期 version=0 更新返回 0 行', stale.rows.length === 0);

console.log('\n[7] DELETE：不能删别人的行');
await asUser(USER_A);
const deleteB = await db.query('delete from public.fandazi_data where user_id = $1 returning user_id', [USER_B]);
check('A 删除 B 的行影响 0 行', deleteB.rows.length === 0);

await asUser(USER_B);
const bStill = await db.query('select user_id from public.fandazi_data');
check('B 的数据仍在', bStill.rows.length === 1);

console.log('\n[8] anon：无表权限');
await asAnon();
await expectError('anon 读取被拒绝', db.query('select * from public.fandazi_data'), /permission denied|拒绝/);
await expectError('anon 写入被拒绝', db.query(
  "insert into public.fandazi_data (user_id, data) values ($1, '{}')",
  [USER_A]
), /permission denied|拒绝/);

console.log('\n[9] 约束：data 必须是 JSON 对象、大小受限');
await asUser(USER_A);
await expectError('data 为数组时被拒绝', db.query(
  "update public.fandazi_data set data = '[]'::jsonb where user_id = $1",
  [USER_A]
), /check constraint|违反/);

console.log('\n[10] 级联删除：删除 Auth 用户会删除其数据');
await asPostgres();
await db.query('delete from auth.users where id = $1', [USER_B]);
const orphan = await db.query('select count(*)::int as n from public.fandazi_data where user_id = $1', [USER_B]);
check('B 的数据随用户删除', Number(orphan.rows[0].n) === 0);

await asUser(USER_A);
const deleteOwn = await db.query('delete from public.fandazi_data where user_id = $1 returning user_id', [USER_A]);
check('A 可以删除自己的数据', deleteOwn.rows.length === 1);

await db.close();

console.log('\n========================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
if (failed > 0) {
  console.log(failures.join('\n'));
  process.exitCode = 1;
}
