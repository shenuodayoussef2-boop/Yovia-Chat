// Yovia Chat text-only history-share probe. Node 18+, no dependencies.
// Needs BASE (default https://yoviachat.vercel.app) and bearer tokens of two SYNTHETIC accounts:
// ADMIN_TOKEN and MEMBER_TOKEN, plus OTHER_TOKEN for the third synthetic account.
// Tokens come from the environment and are never printed. It creates one synthetic group.
const BASE = (process.env.BASE || 'https://yoviachat.vercel.app').replace(/\/$/, '');
const A = process.env.ADMIN_TOKEN, M = process.env.MEMBER_TOKEN, O = process.env.OTHER_TOKEN;
if (!A || !M || !O) { console.error('Set ADMIN_TOKEN, MEMBER_TOKEN and OTHER_TOKEN'); process.exit(2); }
let fails = 0;
const check = (n, ok, x = '') => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : '')); };

async function call(tok, method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(tok ? { Authorization: 'Bearer ' + tok } : {}), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = null; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
const me = async (tok) => (await call(tok, 'GET', '/api/me')).j?.user?.id;
const msgs = async (tok, g) => (await call(tok, 'GET', `/api/chats/${g}/messages?limit=50`)).j?.messages || [];
// Join/leave notices are rows too; only real messages count as history.
const real = (rows) => rows.filter((m) => m.kind !== 'event');

const [memberId, otherId] = [await me(M), await me(O)];
check('member and other ids resolve', !!memberId && !!otherId);

// A group with old text and one old image, then both members join: both start cut off.
// The group needs one member to exist, so it starts with the other account and drops them again.
const made = await call(A, 'POST', '/api/chats/group', { title: 'probe text share', member_ids: [otherId] });
const G = made.j?.conversation_id;
check('group created', made.s < 300 && !!G, `status=${made.s}`);
await call(A, 'DELETE', `/api/chats/${G}/members/${otherId}`);
await call(A, 'POST', `/api/chats/${G}/messages`, { body: 'old one' });
await call(A, 'POST', `/api/chats/${G}/messages`, { body: 'old two' });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const boundary = '----probe' + Date.now();
const up = await fetch(BASE + `/api/chats/${G}/images`, {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + A, 'Content-Type': 'multipart/form-data; boundary=' + boundary },
  body: Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="probe.png"\r\nContent-Type: image/png\r\n\r\n`),
    png, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]),
});
check('admin posted an old image', up.status < 300, `status=${up.status}`);
await call(A, 'POST', `/api/chats/${G}/messages`, { body: 'old three' });

const oldRows = await msgs(A, G);
const oldText = oldRows.filter((m) => !m.image_url && m.body);
check('three old text messages and one old image exist', oldText.length === 3 && oldRows.some((m) => m.image_url), `text=${oldText.length}`);

for (const tok of [M]) {
  const code = (await call(A, 'GET', `/api/chats/${G}/invite`)).j?.code;
  await call(tok, 'POST', `/api/invites/${code}/join`, {});
}
check('new member starts with no old messages', real(await msgs(M, G)).length === 0);

// 1. Denial.
check('non-admin cannot preview (403)', (await call(M, 'GET', `/api/chats/${G}/history/share?user_id=${otherId}`)).s === 403);
check('non-admin cannot confirm (403)', (await call(M, 'POST', `/api/chats/${G}/history/share`, { user_id: otherId, confirm: true })).s === 403);

// 2. The preview states exactly what is covered.
const preview = await call(A, 'GET', `/api/chats/${G}/history/share?user_id=${memberId}`);
const p = preview.j || {};
check('preview returns the reviewed text set', preview.s === 200 && p.message_count === 3 && p.text_only === true, `count=${p.message_count}`);
check('preview says old attachments are excluded', p.attachments_excluded === 1, `excluded=${p.attachments_excluded}`);
check('preview states text only in words', typeof p.notice === 'string' && p.notice.includes('نص بس'));
check('preview shows a time range and a sample', !!p.from && !!p.to && Array.isArray(p.sample) && p.sample.length === 3);
check('preview carries a confirmation token', typeof p.scope_token === 'string' && p.scope_token.length > 20 && p.expires_in === 600);

// 3. Confirmation needs both the explicit yes and the reviewed token.
check('confirm without confirm:true is refused (422)', (await call(A, 'POST', `/api/chats/${G}/history/share`, { user_id: memberId, scope_token: p.scope_token })).j?.error?.code === 'confirm_required');
check('confirm without a token is refused (422)', (await call(A, 'POST', `/api/chats/${G}/history/share`, { user_id: memberId, confirm: true })).j?.error?.code === 'preview_required');

// 4. A membership change between preview and confirm invalidates it.
const code2 = (await call(A, 'GET', `/api/chats/${G}/invite`)).j?.code;
await call(O, 'POST', `/api/invites/${code2}/join`, {});
const staleMember = await call(A, 'POST', `/api/chats/${G}/history/share`, { user_id: memberId, confirm: true, scope_token: p.scope_token });
check('another member joining invalidates the confirmation (409)', staleMember.s === 409 && staleMember.j?.error?.code === 'scope_changed', `status=${staleMember.s}`);
check('the refusal returns the fresh preview', !!staleMember.j?.error?.preview?.scope_token);
check('member still sees nothing after the refusal', real(await msgs(M, G)).length === 0);

// 5. A fresh preview confirms, and only for that member.
const fresh = (await call(A, 'GET', `/api/chats/${G}/history/share?user_id=${memberId}`)).j;
const shared = await call(A, 'POST', `/api/chats/${G}/history/share`, { user_id: memberId, confirm: true, scope_token: fresh.scope_token });
check('fresh confirmation shares the text', shared.s === 200 && shared.j?.shared_count === 3, `status=${shared.s} count=${shared.j?.shared_count}`);
const memberView = real(await msgs(M, G));
check('member now sees exactly the three old texts', memberView.length === 3 && memberView.every((m) => m.shared === true), `count=${memberView.length}`);
check('the old image stays hidden from the member', !memberView.some((m) => m.image_url));
check('member search finds shared text', ((await call(M, 'GET', `/api/chats/${G}/search?q=old two`)).j?.messages || []).length === 1);

// 6. Other members get nothing.
check('other member still sees nothing', real(await msgs(O, G)).length === 0);
const info = (await call(A, 'GET', `/api/chats/${G}`)).j?.members || [];
check('other member still shows as history hidden', info.find((m) => m.user_id === otherId)?.history_hidden === true);
check('shared member still shows a cutoff', info.find((m) => m.user_id === memberId)?.history_hidden === true);

// 7. The cutoff still applies to everything outside the grant.
await call(A, 'POST', `/api/chats/${G}/messages`, { body: 'after the share' });
const later = real(await msgs(M, G));
check('new messages arrive as normal, not shared', later.some((m) => m.body === 'after the share' && m.shared === false));

// 8. Revoking takes it back.
const revoke = await call(A, 'POST', `/api/chats/${G}/history/revoke`, { user_id: memberId });
check('admin can revoke the shared block', revoke.s === 200 && revoke.j?.revoked_count === 3, `status=${revoke.s}`);
check('member loses the shared text again', (await msgs(M, G)).filter((m) => m.shared).length === 0);

// 9. A narrower reviewed range shares only that part.
const rangePreview = (await call(A, 'GET', `/api/chats/${G}/history/share?user_id=${memberId}&from=${encodeURIComponent(oldText[0].created_at)}&to=${encodeURIComponent(oldText[0].created_at)}`)).j;
check('a narrower range previews one message', rangePreview?.message_count === 1, `count=${rangePreview?.message_count}`);
await call(A, 'POST', `/api/chats/${G}/history/share`, { user_id: memberId, confirm: true, scope_token: rangePreview.scope_token });
check('only the reviewed range becomes visible', (await msgs(M, G)).filter((m) => m.shared).length === 1);

// 10. Leave and rejoin must not bring an old grant back to life.
const beforeLeave = (await msgs(M, G)).filter((m) => m.shared).length;
await call(M, 'POST', `/api/chats/${G}/leave`, {});
check('leaving removes the member', (await call(M, 'GET', `/api/chats/${G}/messages`)).s === 404);
const code3 = (await call(A, 'GET', `/api/chats/${G}/invite`)).j?.code;
await call(M, 'POST', `/api/invites/${code3}/join`, {});
const afterRejoin = (await msgs(M, G)).filter((m) => m.shared).length;
check('rejoining does not revive the old grant', beforeLeave === 1 && afterRejoin === 0, `before=${beforeLeave} after=${afterRejoin}`);

console.log(fails ? `\n${fails} check(s) FAILED` : '\nAll checks passed');
process.exit(fails ? 1 : 0);
