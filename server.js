const path = require('path'), crypto = require('crypto');
const express = require('express'), { Pool } = require('pg');
const https = require('https');
const E = process.env, C = crypto.constants;
const pool = new Pool({ connectionString: E.DATABASE_URL, ssl: { rejectUnauthorized: false } });
// Test server (developerportal.ethiotelebirr.et) certificate self-signed ta'a; production (superapp.ethiomobilemoney.et) sirriitti mirkanaa'a.
const isTestHost = /developerportal\.ethiotelebirr\.et/.test(E.BASE_URL || '');
const agent = new https.Agent({ rejectUnauthorized: !isTestHost });
const app = express();
app.use((req, res, next) => {   // mini app (origin adda) API waamuu danda'uuf
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, x-uid, Authorization', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '2mb', type: ['application/json', 'text/*'] }));
const q = (t, p) => pool.query(t, p);
const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const wrap = f => (req, res) => f(req, res).catch(e => { console.error(e);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Dogoggora server' }); });
const tx = async fn => { const c = await pool.connect(); try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback'); throw e; } finally { c.release(); } };

// ---- Fuulota (faayilii lameen qofa) ----
const page = f => (req, res) => { res.set('Cache-Control', 'no-cache, must-revalidate'); res.sendFile(path.join(__dirname, f)); };
app.get('/', page('index.html')); app.get('/index.html', page('index.html'));
app.get(['/admin', '/admin.html'], page('admin.html'));
app.get('/healthz', (req, res) => res.send('ok'));

// ---- Telebirr ----
const pem = (k, t) => k.includes('BEGIN') ? k.replace(/\\n/g, '\n') : `-----BEGIN ${t}-----\n${k.match(/.{1,64}/g).join('\n')}\n-----END ${t}-----`;
const toStr = o => { const f = {};
  for (const [k, v] of Object.entries(o)) { if (['sign', 'sign_type', 'header', 'refer_args'].includes(k) || v == null) continue;
    k === 'biz_content' ? Object.assign(f, v) : (f[k] = v); }
  return Object.keys(f).sort().map(k => `${k}=${f[k]}`).join('&'); };
const sign = s => crypto.sign('sha256', Buffer.from(s), { key: pem(E.TELEBIRR_PRIVATE_KEY, 'PRIVATE KEY'),
  padding: C.RSA_PKCS1_PSS_PADDING, saltLength: C.RSA_PSS_SALTLEN_DIGEST }).toString('base64');
const verify = o => { try { return crypto.verify('sha256', Buffer.from(toStr(o)), { key: pem(E.TELEBIRR_PUBLIC_KEY, 'PUBLIC KEY'),
  padding: C.RSA_PKCS1_PSS_PADDING, saltLength: C.RSA_PSS_SALTLEN_AUTO }, Buffer.from(o.sign || '', 'base64')); } catch { return false; } };
function post(p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(E.BASE_URL + p), data = JSON.stringify(body);
    const r = https.request({ hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'POST', agent, timeout: 20000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-APP-Key': E.FABRIC_APP_ID, ...headers } }, res => {
      let t = ''; res.on('data', d => t += d);
      res.on('end', () => { try { resolve(JSON.parse(t)); } catch { reject(new Error('Telebirr deebii JSON miti: ' + t.slice(0, 100))); } });
    });
    r.on('timeout', () => r.destroy(new Error('Telebirr timeout')));
    r.on('error', reject); r.write(data); r.end();
  });
}

async function checkout(orderId, title, total, inApp) {
  const { token } = await post('/payment/v1/token', { appSecret: E.TELEBIRR_APP_SECRET });
  if (!token) throw bad('Telebirr token hin argamne', 502);
  const body = { timestamp: String(Math.floor(Date.now() / 1000)), nonce_str: crypto.randomBytes(16).toString('hex'),
  method: 'payment.preorder', version: '1.0',
  biz_content: { notify_url: E.NOTIFY_URL, appid: E.MERCHANT_APP_ID, merch_code: E.MERCH_CODE, merch_order_id: orderId,
  trade_type: inApp ? 'InApp' : 'Checkout', title: String(title).slice(0, 60), total_amount: total.toFixed(2),
  trans_currency: 'ETB', timeout_express: '120m', business_type: 'BuyGoods', payee_identifier: E.MERCH_CODE,
  payee_identifier_type: '04', payee_type: '5000', redirect_url: E.SITE_URL } };
  body.sign = sign(toStr(body)); body.sign_type = 'SHA256WithRSA';
  const pre = await post('/payment/v1/merchant/preOrder', body, { Authorization: token });
  const prepay = pre && pre.biz_content && pre.biz_content.prepay_id;
  if (!prepay) { console.error(pre); throw bad("Order uumuun hin danda'amne", 502); }
  const m = { appid: E.MERCHANT_APP_ID, merch_code: E.MERCH_CODE, nonce_str: crypto.randomBytes(16).toString('hex'),
  prepay_id: prepay, timestamp: String(Math.floor(Date.now() / 1000)) };
  const raw = toStr(m).trim(), sg = sign(raw);
  return { rawRequest: `${raw}&sign=${sg}&sign_type=SHA256WithRSA`, checkoutUrl: `${E.WEB_BASE}${raw}&sign=${sg}&sign_type=SHA256WithRSA&version=1.0&trade_type=Checkout` };
}

// ---- Maamilaa ----
const A = `id, item_name "itemName", (item_image <> '') "hasImage", length(item_image) "imgLen", service_fee::float "serviceFee", auction_code "auctionCode",
  end_time::float "endTime", views, bid_count "bidCount", is_closed "isClosed", is_winner_published "isWinnerPublished", winner, winner_paid "winnerPaid", category`;
app.get('/api/auctions', wrap(async (req, res) => res.json((await q(`select ${A} from auctions order by created_at`)).rows)));
app.post('/api/auctions/:id/view', wrap(async (req, res) => { await q('update auctions set views=views+1 where id=$1', [req.params.id]); res.json({ ok: 1 }); }));
app.get('/api/auctions/:id/image', wrap(async (req, res) => {
  const r = (await q('select item_image from auctions where id=$1', [req.params.id])).rows[0];
  const m = r && /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s.exec(r.item_image || '');
  if (!m) return res.status(404).end();
  res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=300' }); res.send(Buffer.from(m[2], 'base64')); }));
app.get('/api/my-bids', wrap(async (req, res) => {   // bid kiyya meeshaa hundaaf
  const uid = req.get('x-uid') || '';
  const un = (await q("select distinct order_id from bids where uid=$1 and status='unpaid' and created_at>$2", [uid, Date.now() - 3 * 3600e3])).rows;
  un.forEach(o => reconcile(o.order_id).catch(e => console.error('reconcile', e.message)));
  res.json((await q('select b.auction_id "auctionId", b.amount::float amount, b.status, b.created_at::float "createdAt", (a.is_winner_published and a.winner_bid_id = b.id) as win from bids b join auctions a on a.id=b.auction_id where b.uid=$1 order by b.created_at', [uid])).rows); }));
app.get('/api/auctions/:id/my-bids', wrap(async (req, res) => {
  const uid = req.get('x-uid') || '';
  const un = (await q("select distinct order_id from bids where auction_id=$1 and uid=$2 and status='unpaid' and created_at>$3",
    [req.params.id, uid, Date.now() - 3 * 3600e3])).rows;
  un.forEach(o => reconcile(o.order_id).catch(e => console.error('reconcile', e.message)));
  res.json((await q('select b.amount::float amount, b.status, b.created_at::float "createdAt", (a.is_winner_published and a.winner_bid_id = b.id) as win from bids b join auctions a on a.id=b.auction_id where b.auction_id=$1 and b.uid=$2 order by b.created_at', [req.params.id, uid])).rows); }));

app.post('/api/order', wrap(async (req, res) => {
  const uid = req.get('x-uid') || '';
  if (!/^[0-9a-f-]{36}$/.test(uid)) throw bad('Seensa dogoggora');
  const { auctionId, name, phone, amounts, inApp } = req.body || {};
  const rawAmts = (Array.isArray(amounts) ? amounts : []).map(x => String(x).trim());
  if (rawAmts.some(x => !/^\d{1,7}(\.\d{1,2})?$/.test(x) || parseFloat(x) < 1)) throw bad('Gatiin xiqqaaf 1.00 Br fi digit 2 qofa (fkn 1.25)');
  const list = [...new Set(rawAmts.map(x => Math.round(parseFloat(x) * 100)))].map(c => c / 100);
  if (!/^[0-9]{10}$/.test(phone || '') || !String(name || '').trim() || String(name).length > 60 || !list.length || list.length > 20) throw bad('Odeeffannoon sirrii miti');
  const a = (await q(`select ${A} from auctions where id=$1`, [String(auctionId)])).rows[0];
  if (!a || a.isClosed || a.isWinnerPublished || Date.now() >= a.endTime) throw bad('Caalbaasiin cufameera');
  const total = a.serviceFee * list.length, orderId = crypto.randomBytes(10).toString('hex'), now = Date.now();
  await tx(async c => {
    await c.query('insert into orders(id,auction_id,uid,total,created_at) values($1,$2,$3,$4,$5)', [orderId, a.id, uid, total, now]);
    for (let i = 0; i < list.length; i++)
      await c.query('insert into bids(auction_id,uid,name,phone,amount,order_id,created_at) values($1,$2,$3,$4,$5,$6,$7)',
        [a.id, uid, String(name).trim(), phone, list[i], orderId, now + i]);
  });
  try {
    const out = await checkout(orderId, a.itemName, total, inApp);
    res.json({ orderId, ...out });
  } catch (e) {
    console.error('telebirr order failed:', e);
    await q('delete from bids where order_id=$1', [orderId]); await q('delete from orders where id=$1', [orderId]);
    throw bad('Telebirr dogoggora: ' + (e.status ? e.message : ((e.cause && e.cause.code) || e.message)), 502);
  }
}));

const haveKey = () => !!E.TELEBIRR_PUBLIC_KEY && E.TELEBIRR_PUBLIC_KEY.trim() !== 'TEMP' && E.TELEBIRR_PUBLIC_KEY.length > 100;

async function settle(orderId, amount, paymentOrderId) {   // idempotent: bid approve + bid_count
  await tx(async c => {
    const o = (await c.query('select * from orders where id=$1 for update', [orderId])).rows[0];
    if (!o) throw bad('order hin jiru');
    if (o.status === 'paid') return;
    if (Math.abs(Number(amount) - Number(o.total)) > 0.001) throw bad('hamma kaffaltii wal hin gitu');
    const r = await c.query("update bids set status='approved' where order_id=$1 and status='unpaid'", [o.id]);
    await c.query("update orders set status='paid', payment_order_id=$2 where id=$1", [o.id, paymentOrderId || null]);
    await c.query('update auctions set bid_count=bid_count+$2 where id=$1', [o.auction_id, r.rowCount]);
  });
}

async function queryOrder(orderId) {   // telebirr: /payment/v1/merchant/queryOrder
  const { token } = await post('/payment/v1/token', { appSecret: E.TELEBIRR_APP_SECRET });
  if (!token) throw bad('Telebirr token hin argamne', 502);
  const body = { timestamp: String(Math.floor(Date.now() / 1000)), nonce_str: crypto.randomBytes(16).toString('hex'),
    method: 'payment.queryorder', version: '1.0',
    biz_content: { appid: E.MERCHANT_APP_ID, merch_code: E.MERCH_CODE, merch_order_id: orderId } };
  body.sign = sign(toStr(body)); body.sign_type = 'SHA256WithRSA';
  return post('/payment/v1/merchant/queryOrder', body, { Authorization: token });
}

const lastCheck = new Map();
async function reconcile(orderId) {
  if (Date.now() - (lastCheck.get(orderId) || 0) < 15000) return;   // throttle
  lastCheck.set(orderId, Date.now());
  const r = await queryOrder(orderId);
  if (!r || r.result !== 'SUCCESS' || !r.biz_content) return;
  if (haveKey() && !verify(r)) { console.error('queryOrder: bad response signature'); return; }
  const b = r.biz_content;
  if ([b.trade_status, b.order_status].includes('PAY_SUCCESS')) await settle(orderId, b.total_amount, b.payment_order_id);
}

app.post('/telebirr/notify', wrap(async (req, res) => {
  const n = req.body || {};
  if (!/^[A-Za-z0-9]+$/.test(String(n.merch_order_id || ''))) return res.status(400).send('bad order');
  if (haveKey()) {                                   // public key jira: mallattoo mirkaneessi
    if (!verify(n)) return res.status(400).send('bad signature');
    if (n.trade_status === 'Completed') await settle(n.merch_order_id, n.total_amount, n.payment_order_id);
  } else {                                           // public key hin jiru: body hin amanin, telebirr irraa gaafadhu
    lastCheck.delete(n.merch_order_id);
    await reconcile(n.merch_order_id);
  }
  res.json({ code: 0, msg: 'success' });
}));

// ---- Admin ----
const sig = s => crypto.createHmac('sha256', E.SESSION_SECRET).update(s).digest('hex');
const h = s => crypto.createHash('sha256').update(String(s)).digest();
app.post('/api/admin/login', wrap(async (req, res) => {
  if (!crypto.timingSafeEqual(h((req.body || {}).password), h(E.ADMIN_PASSWORD))) {
    await new Promise(r => setTimeout(r, 1000)); throw bad('Password dogoggora', 401); }
  const exp = String(Date.now() + 12 * 3600e3); res.json({ token: `${exp}.${sig(exp)}` });
}));
const adm = (req, res, next) => { const [exp, s] = (req.get('authorization') || '').replace('Bearer ', '').split('.');
  if (!s || s.length !== 64 || +exp < Date.now() || !crypto.timingSafeEqual(Buffer.from(sig(exp)), Buffer.from(s)))
    return res.status(401).json({ error: 'Seenuu qabda' }); next(); };
const F = { itemName: 'item_name', itemImage: 'item_image', serviceFee: 'service_fee', auctionCode: 'auction_code',
  endTime: 'end_time', isClosed: 'is_closed', isWinnerPublished: 'is_winner_published', category: 'category' };
const CATS = ['electronics', 'phones', 'appliances', 'vehicles', 'property', 'other'];

app.post('/api/admin/auctions', adm, wrap(async (req, res) => {
  const b = req.body || {}, id = 'item_' + Date.now();
  await q('insert into auctions(id,item_name,item_image,service_fee,auction_code,end_time,is_closed,created_at,category) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [id, String(b.itemName), b.itemImage || '', Number(b.serviceFee), String(b.auctionCode), Number(b.endTime), Number(b.endTime) <= Date.now(), Date.now(), CATS.includes(b.category) ? b.category : 'other']);
  res.json({ id }); }));
app.put('/api/admin/auctions/:id', adm, wrap(async (req, res) => {
  if ('category' in req.body && !CATS.includes(req.body.category)) throw bad('Gosa dogoggora');
  const sets = [], vals = [];
  for (const [k, col] of Object.entries(F)) if (k in req.body) { vals.push(req.body[k]); sets.push(`${col}=$${vals.length}`); }
  if ('winner' in req.body) { vals.push(req.body.winner ? JSON.stringify(req.body.winner) : null); sets.push(`winner=$${vals.length}`); }
  if (req.body.isWinnerPublished === false) sets.push('winner_bid_id=null', 'winner_uid=null', 'winner_paid=false');
  if (!sets.length) throw bad('Jijjiirama hin jiru');
  vals.push(req.params.id); await q(`update auctions set ${sets.join(',')} where id=$${vals.length}`, vals); res.json({ ok: 1 }); }));
app.delete('/api/admin/auctions/:id', adm, wrap(async (req, res) => { await q('delete from auctions where id=$1', [req.params.id]); res.json({ ok: 1 }); }));
app.get('/api/admin/auctions/:id/bids', adm, wrap(async (req, res) => res.json((await q(
  'select id, name, phone, amount::float amount, order_id "refId", status, created_at::float "createdAt" from bids where auction_id=$1 order by created_at', [req.params.id])).rows)));
app.put('/api/admin/bids/:id', adm, wrap(async (req, res) => {
  const s = (req.body || {}).status; if (!['approved', 'rejected', 'unpaid'].includes(s)) throw bad('status');
  await q('update bids set status=$2 where id=$1', [req.params.id, s]);
  await q("update auctions set bid_count=(select count(*) from bids where auction_id=auctions.id and status='approved') where id=(select auction_id from bids where id=$1)", [req.params.id]);
  res.json({ ok: 1 }); }));
app.post('/api/admin/auctions/:id/publish', adm, wrap(async (req, res) => {
  const bids = (await q("select id, uid, name, phone, amount::float amount from bids where auction_id=$1 and status='approved'", [req.params.id])).rows;
  const f = {}; bids.forEach(b => f[b.amount] = (f[b.amount] || 0) + 1);
  const u = bids.filter(b => f[b.amount] === 1), w = u.length ? u.reduce((m, b) => b.amount < m.amount ? b : m) : null;
  const ph = w ? w.phone.slice(0, 4) + '****' + w.phone.slice(-2) : '';
  await q('update auctions set is_winner_published=true, is_closed=true, winner=$2, winner_bid_id=$3, winner_uid=$4, winner_paid=false where id=$1',
    [req.params.id, w ? JSON.stringify({ name: w.name, phone: ph, amount: w.amount }) : null, w ? w.id : null, w ? w.uid : null]);
  res.json({ ok: 1 }); }));
app.post('/api/admin/auctions/:id/unpublish', adm, wrap(async (req, res) => {
  await q('update auctions set is_winner_published=false, winner=null, winner_bid_id=null, winner_uid=null, winner_paid=false where id=$1', [req.params.id]);
  res.json({ ok: 1 }); }));
app.post('/api/admin/auctions/:id/winner-paid', adm, wrap(async (req, res) => {
  await q('update auctions set winner_paid=$2 where id=$1 and is_winner_published', [req.params.id, !!(req.body || {}).paid]);
  res.json({ ok: 1 }); }));
app.post('/api/admin/auctions/:id/reset', adm, wrap(async (req, res) => {
  await q('delete from bids where auction_id=$1', [req.params.id]);
  await q('update auctions set views=0,bid_count=0,winner=null,is_closed=false,is_winner_published=false,winner_bid_id=null,winner_uid=null,winner_paid=false,auction_code=$2 where id=$1',
    [req.params.id, String(Math.floor(100 + Math.random() * 900))]); res.json({ ok: 1 }); }));

app.listen(E.PORT || 3000, () => console.log('Narobika server ON'));
