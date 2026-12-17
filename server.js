const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const initSqlJs = require('sql.js');

const app = express();
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST || '127.0.0.1';
const dataDir = process.env.NSKPC_DATA_DIR || path.join(__dirname, '..', 'nskpc-data');
const dbFile = path.join(dataDir, 'nskpc.sqlite');
const orderStatuses = ['Новый', 'В обработке', 'Готов к выдаче', 'Отправлен', 'Выполнен', 'Отменён'];
const categories = ['Игровые ПК', 'Ноутбуки', 'Комплектующие', 'Периферия'];
const productFields = [
  'name', 'category', 'price', 'image', 'specs', 'description',
  'cpu', 'gpu', 'ram', 'storage', 'motherboard', 'power', 'warranty', 'icon', 'label'
];
const placeholders = productFields.map(() => '?').join(', ');
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const authWindow = 15 * 60 * 1000;
const authAttempts = new Map();

let SQL;
let db;
let lastSaved;
function all(sql, params = []) {
  const statement = db.prepare(sql);
  try {
    statement.bind(params);
    const rows = [];
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally {
    statement.free();
  }
}
function get(sql, params = []) {
  return all(sql, params)[0];
}
function lastId() {
  return get('SELECT last_insert_rowid() AS id').id;
}
function saveDb() {
  const snapshot = Buffer.from(db.export());
  const pending = dbFile + '.tmp';
  try {
    fs.writeFileSync(pending, snapshot, { mode: 0o600 });
    fs.renameSync(pending, dbFile);
    lastSaved = snapshot;
  } finally {
    db.run('PRAGMA foreign_keys = ON');
  }
}
function persist(work) {
  db.run('BEGIN');
  let result;
  try {
    result = work();
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
  try {
    saveDb();
  } catch (error) {
    db.close();
    db = new SQL.Database(lastSaved);
    db.run('PRAGMA foreign_keys = ON');
    throw error;
  }
  return result;
}
function addColumns(table, definitions) {
  const existing = new Set(all('PRAGMA table_info(' + table + ')').map(column => column.name));
  for (const [column, definition] of Object.entries(definitions)) {
    if (!existing.has(column)) db.run('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  }
}
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}
function publicUser({ id, name, email, role }) {
  return { id, name, email, role };
}
function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.run("DELETE FROM sessions WHERE created_at <= datetime('now', '-7 days')");
  db.run('INSERT INTO sessions(token,user_id) VALUES(?,?)', [token, user.id]);
  return { token, user: publicUser(user) };
}
function auth(req, res, next) {
  const match = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') || '');
  const user = match && get(
    "SELECT users.id, users.name, users.email, users.role FROM sessions " +
    "JOIN users ON users.id=sessions.user_id WHERE sessions.token=? AND sessions.created_at > datetime('now', '-7 days')",
    [match[1]]
  );
  if (!user) return res.status(401).json({ error: 'Требуется войти в аккаунт.' });
  req.user = user;
  req.token = match[1];
  next();
}
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Требуется аккаунт администратора.' });
  next();
}
function limitAuth(req, res, next) {
  const now = Date.now();
  const ip = req.ip;
  let attempt = authAttempts.get(ip);
  if (!attempt || attempt.expires <= now) {
    attempt = { count: 0, expires: now + authWindow };
    authAttempts.set(ip, attempt);
  }
  if (attempt.count >= 30) {
    res.set('Retry-After', String(Math.ceil((attempt.expires - now) / 1000)));
    return res.status(429).json({ error: 'Слишком много попыток. Попробуйте позже.' });
  }
  attempt.count += 1;
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, attempt] of authAttempts) {
    if (attempt.expires <= now) authAttempts.delete(ip);
  }
}, authWindow).unref();

function provisionAdmin() {
  const email = text(process.env.NSKPC_ADMIN_EMAIL).toLowerCase();
  const hash = process.env.NSKPC_ADMIN_PASSWORD_HASH;
  if (!email && !hash) return;
  if (!emailPattern.test(email) || !/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash || '')) {
    throw new Error('Для создания администратора укажите почту и bcrypt-хеш пароля.');
  }
  const user = get('SELECT role FROM users WHERE email=?', [email]);
  if (user?.role === 'admin') return;
  if (user) throw new Error('Адрес администратора уже занят покупателем.');
  db.run("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'admin')", ['Администратор', email, hash]);
}
function productData(body) {
  if (!body) return null;
  const product = Object.fromEntries(productFields.map(field => [field, text(body[field])]));
  product.price = body.price;
  product.icon ||= '▣';
  if (!product.name || !categories.includes(product.category) ||
      !Number.isSafeInteger(product.price) || product.price < 0 || product.price > 1_000_000_000 ||
      typeof body.active !== 'boolean') return null;
  for (const field of productFields.filter(field => field !== 'price')) {
    const limit = field === 'description' ? 4000 : field === 'image' ? 2000 : 240;
    if (product[field].length > limit) return null;
  }
  if (product.image) {
    try {
      if (new URL(product.image).protocol !== 'https:') return null;
    } catch {
      return null;
    }
  }
  return [...productFields.map(field => product[field]), Number(body.active)];
}

function setupAdminRoutes() {
  const admin = express.Router();
  admin.use(auth, requireAdmin);
  admin.get('/products', (_req, res) => res.json(all('SELECT * FROM products ORDER BY id')));
  admin.post('/products', (req, res) => {
    const values = productData(req.body);
    if (!values) return res.status(400).json({ error: 'Проверьте название, категорию, цену и ссылку на фото.' });
    const id = persist(() => {
      db.run('INSERT INTO products (' + productFields.join(', ') + ', active) VALUES (' + placeholders + ', ?)', values);
      return lastId();
    });
    res.status(201).json(get('SELECT * FROM products WHERE id=?', [id]));
  });
  admin.put('/products/:id', (req, res) => {
    const id = Number(req.params.id);
    const values = productData(req.body);
    if (!values) return res.status(400).json({ error: 'Проверьте название, категорию, цену и ссылку на фото.' });
    if (!get('SELECT id FROM products WHERE id=?', [id])) return res.status(404).json({ error: 'Товар не найден.' });
    persist(() => {
      db.run('UPDATE products SET ' + productFields.map(field => field + '=?').join(', ') + ', active=? WHERE id=?', [...values, id]);
      if (!req.body.active) db.run('DELETE FROM cart_items WHERE product_id=?', [id]);
    });
    res.json(get('SELECT * FROM products WHERE id=?', [id]));
  });
  admin.get('/orders', (req, res) => {
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    if (!Number.isSafeInteger(before) || before < 1) return res.status(400).json({ error: 'Некорректный номер заказа.' });
    const orders = all(
      'SELECT id, customer_name, delivery_method, status, total, created_at FROM orders WHERE id < ? ORDER BY id DESC LIMIT 51',
      [before]
    );
    const hasMore = orders.length > 50;
    if (hasMore) orders.pop();
    res.json({ orders, statuses: orderStatuses, next: hasMore ? orders.at(-1).id : null });
  });
  admin.get('/orders/:id', (req, res) => {
    const order = get('SELECT * FROM orders WHERE id=?', [Number(req.params.id)]);
    if (!order) return res.status(404).json({ error: 'Заказ не найден.' });
    const items = all(
      'SELECT product_id, product_name, unit_price, quantity FROM order_items WHERE order_id=? ORDER BY id',
      [order.id]
    );
    res.json({ ...order, items });
  });
  admin.patch('/orders/:id', (req, res) => {
    const status = req.body?.status;
    const id = Number(req.params.id);
    if (!orderStatuses.includes(status)) return res.status(400).json({ error: 'Выберите статус заказа.' });
    if (!get('SELECT id FROM orders WHERE id=?', [id])) return res.status(404).json({ error: 'Заказ не найден.' });
    persist(() => db.run('UPDATE orders SET status=? WHERE id=?', [status, id]));
    res.json({ id, status });
  });
  app.use('/api/admin', admin);
}

function setupStoreRoutes() {
  app.get('/api/products', (_req, res) => res.json(all('SELECT * FROM products WHERE active=1 ORDER BY id')));
  app.post('/api/register', limitAuth, async (req, res, next) => {
    const name = text(req.body?.name);
    const email = text(req.body?.email).toLowerCase();
    const password = req.body?.password;
    if (!name || name.length > 100 || email.length > 254 || !emailPattern.test(email) ||
        typeof password !== 'string' || password.length < 6 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: 'Укажите имя, корректную почту и пароль от 6 символов (до 72 байт).' });
    }
    try {
      if (get('SELECT id FROM users WHERE email=?', [email])) {
        return res.status(409).json({ error: 'Этот адрес уже зарегистрирован.' });
      }
      const passwordHash = await bcrypt.hash(password, 12);
      const session = persist(() => {
        db.run("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'customer')", [name, email, passwordHash]);
        return createSession({ id: lastId(), name, email, role: 'customer' });
      });
      res.json(session);
    } catch (error) {
      if (String(error).includes('UNIQUE constraint failed: users.email')) {
        return res.status(409).json({ error: 'Этот адрес уже зарегистрирован.' });
      }
      next(error);
    }
  });
  app.post('/api/login', limitAuth, async (req, res, next) => {
    const email = text(req.body?.email).toLowerCase();
    const password = req.body?.password;
    try {
      const user = get('SELECT * FROM users WHERE email=?', [email]);
      if (!user || typeof password !== 'string' || !(await bcrypt.compare(password, user.password_hash))) {
        return res.status(401).json({ error: 'Неверная почта или пароль.' });
      }
      res.json(persist(() => createSession(user)));
    } catch (error) {
      next(error);
    }
  });
  app.get('/api/account', auth, (req, res) => res.json(req.user));
  app.post('/api/logout', auth, (req, res) => {
    persist(() => db.run('DELETE FROM sessions WHERE token=?', [req.token]));
    res.json({ ok: true });
  });
  app.get('/api/cart', auth, (req, res) => res.json(all(
    'SELECT p.id, c.quantity FROM cart_items c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.active=1',
    [req.user.id]
  )));
  app.put('/api/cart/:id', auth, (req, res) => {
    const id = Number(req.params.id);
    const quantity = Number(req.body?.quantity);
    if (!get('SELECT id FROM products WHERE id=? AND active=1', [id])) return res.status(404).json({ error: 'Товар недоступен.' });
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) return res.status(400).json({ error: 'Некорректное количество.' });
    persist(() => {
      if (quantity === 0) db.run('DELETE FROM cart_items WHERE user_id=? AND product_id=?', [req.user.id, id]);
      else db.run(
        'INSERT INTO cart_items(user_id,product_id,quantity) VALUES(?,?,?) ' +
        'ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=excluded.quantity',
        [req.user.id, id, quantity]
      );
    });
    res.json({ ok: true });
  });
  app.post('/api/orders', auth, (req, res) => {
    const customerName = text(req.body?.customerName);
    const phone = text(req.body?.phone);
    const email = text(req.body?.email).toLowerCase();
    const deliveryMethod = text(req.body?.deliveryMethod);
    const address = text(req.body?.address);
    const paymentMethod = text(req.body?.paymentMethod);
    const comment = text(req.body?.comment);
    if (!customerName || customerName.length > 100 || !/^\+?[0-9 ()-]{7,20}$/.test(phone) ||
        email.length > 254 || !emailPattern.test(email)) {
      return res.status(400).json({ error: 'Укажите имя, корректный телефон и электронную почту.' });
    }
    if (!['Самовывоз', 'Курьер'].includes(deliveryMethod)) return res.status(400).json({ error: 'Выберите способ получения заказа.' });
    if (deliveryMethod === 'Курьер' && (!address || address.length > 500)) return res.status(400).json({ error: 'Укажите адрес доставки (до 500 символов).' });
    if (!['При получении', 'Банковская карта (демо)'].includes(paymentMethod)) return res.status(400).json({ error: 'Выберите способ оплаты.' });
    if (comment.length > 500) return res.status(400).json({ error: 'Комментарий должен быть не длиннее 500 символов.' });

    const items = all(
      'SELECT p.id,p.name,p.price,c.quantity FROM cart_items c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.active=1',
      [req.user.id]
    );
    if (!items.length) return res.status(400).json({ error: 'Корзина пуста.' });
    const total = items.reduce((sum, product) => sum + product.price * product.quantity, 0);
    const orderId = persist(() => {
      db.run(
        'INSERT INTO orders(user_id,total,customer_name,customer_phone,customer_email,delivery_method,delivery_address,payment_method,customer_comment) VALUES(?,?,?,?,?,?,?,?,?)',
        [req.user.id, total, customerName, phone, email, deliveryMethod, deliveryMethod === 'Курьер' ? address : 'Самовывоз', paymentMethod, comment]
      );
      const id = lastId();
      for (const product of items) {
        db.run(
          'INSERT INTO order_items(order_id,product_id,product_name,unit_price,quantity) VALUES(?,?,?,?,?)',
          [id, product.id, product.name, product.price, product.quantity]
        );
      }
      db.run('DELETE FROM cart_items WHERE user_id=?', [req.user.id]);
      return id;
    });
    res.json({ ok: true, orderId, total, customerName });
  });
}

async function start() {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  SQL = await initSqlJs({ locateFile: file => path.join(__dirname, 'node_modules', 'sql.js', 'dist', file) });
  lastSaved = fs.existsSync(dbFile) ? fs.readFileSync(dbFile) : undefined;
  db = new SQL.Database(lastSaved);
  db.run(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  addColumns('products', { active: 'INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1))' });
  addColumns('users', { role: "TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('customer', 'admin'))" });
  addColumns('orders', {
    customer_name: 'TEXT', customer_phone: 'TEXT', customer_email: 'TEXT',
    delivery_method: 'TEXT', delivery_address: 'TEXT', payment_method: 'TEXT', customer_comment: 'TEXT'
  });
  for (const product of require('./products.json')) {
    db.run(
      'INSERT OR IGNORE INTO products (id, ' + productFields.join(', ') + ') VALUES (?, ' + placeholders + ')',
      [product.id, ...productFields.map(field => product[field])]
    );
  }
  provisionAdmin();
  saveDb();

  app.disable('x-powered-by');
  if (process.env.NSKPC_TRUST_PROXY === 'loopback') app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff'
    });
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '24kb' }));

  for (const [route, file] of Object.entries({
    '/': 'index.html', '/index.html': 'index.html', '/admin': 'admin.html',
    '/style.css': 'style.css', '/app.js': 'app.js', '/admin.css': 'admin.css', '/admin.js': 'admin.js', '/client.js': 'client.js'
  })) {
    app.get(route, (_req, res) => res.sendFile(file, { root: __dirname }));
  }
  setupStoreRoutes();
  setupAdminRoutes();
  app.get('/api/health', (_req, res) => res.json({ ok: true, database: 'SQLite (sql.js)' }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Маршрут не найден.' }));
  app.use((error, _req, res, _next) => {
    if (error.status === 400) return res.status(400).json({ error: 'Некорректный запрос.' });
    if (error.status === 413) return res.status(413).json({ error: 'Слишком большой запрос.' });
    console.error(error.message);
    res.status(500).json({ error: 'Не удалось обработать запрос.' });
  });
  const server = app.listen(port, host, () => console.log('nskPC запущен: http://' + host + ':' + server.address().port));
}

start().catch(error => {
  console.error('Ошибка запуска nskPC:', error.message);
  process.exitCode = 1;
});

