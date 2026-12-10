const { test, expect } = require('playwright/test');
const { randomUUID } = require('node:crypto');

test.use({ baseURL: process.env.API_URL || 'http://127.0.0.1:8000' });
test.beforeAll(() => {
  if (process.env.QA_DISPOSABLE_SQLITE !== '1') {
    throw new Error('Set QA_DISPOSABLE_SQLITE=1 only after verifying the backend uses a disposable local SQLite app.db');
  }
});
const unique = () => randomUUID().slice(0, 12);
const headers = (token) => ({ Authorization: `Bearer ${token}` });

async function account(request) {
  const id = unique();
  const data = { email: `qa-${id}@example.invalid`, username: `qa_${id}`, password: `Qa-${randomUUID()}` };
  const created = await request.post('/api/auth/register', { data });
  expect(created.status()).toBe(201);
  const user = await created.json();
  expect(user).toMatchObject({ email: data.email, username: data.username, is_admin: false, id: expect.any(Number) });
  expect(user).not.toHaveProperty('hashed_password');
  const login = await request.post('/api/auth/login', { data: { email: data.email, password: data.password } });
  expect(login.status()).toBe(200);
  const body = await login.json();
  expect(body).toMatchObject({ token_type: 'bearer', access_token: expect.any(String) });
  return { ...data, user, token: body.access_token };
}

async function admin(request) {
  const email = process.env.QA_ADMIN_EMAIL;
  const password = process.env.QA_ADMIN_PASSWORD;
  if (!email || !password) throw new Error('Set QA_ADMIN_EMAIL and QA_ADMIN_PASSWORD from the local seed only');
  const response = await request.post('/api/auth/login', { data: { email, password } });
  expect(response.status()).toBe(200);
  return (await response.json()).access_token;
}

async function product(request, token, overrides = {}) {
  const data = { name: `QA product ${unique()}`, price: 12.5, stock: 6, category: `QA-${unique()}`, ...overrides };
  const response = await request.post('/api/products/', { headers: headers(token), data });
  expect(response.status()).toBe(201);
  return await response.json();
}

// Test data is confined to the disposable SQLite database. Orders and users have no delete API.
test('AC-1 TC-AUTH-001 register, login and own profile', async ({ request }) => {
  const created = await account(request);
  const me = await request.get('/api/auth/me', { headers: headers(created.token) });
  expect(me.status()).toBe(200);
  expect(await me.json()).toMatchObject({ id: created.user.id, email: created.email, is_admin: false });
});

test('AC-1 TC-AUTH-002 duplicate registration and invalid credentials are rejected', async ({ request }) => {
  const created = await account(request);
  const duplicate = await request.post('/api/auth/register', { data: { email: created.email, username: `different_${unique()}`, password: created.password } });
  expect(duplicate.status()).toBe(400);
  const invalid = await request.post('/api/auth/login', { data: { email: created.email, password: 'incorrect' } });
  expect(invalid.status()).toBe(401);
  expect(await invalid.json()).toMatchObject({ detail: 'Invalid credentials' });
});

test('AC-1 TC-AUTH-003 protected endpoints deny missing token', async ({ request }) => {
  for (const [method, path, data] of [
    ['get', '/api/auth/me'], ['get', '/api/cart/'], ['delete', '/api/cart/'],
    ['post', '/api/cart/items', { product_id: 1, quantity: 1 }],
    ['get', '/api/orders/'], ['post', '/api/orders/', {}],
    ['get', '/api/orders/admin/all'], ['post', '/api/products/', { name: 'blocked', price: 1 }],
  ]) {
    const response = await request[method](path, data === undefined ? {} : { data });
    expect(response.status(), `${method.toUpperCase()} ${path}`).toBe(401);
  }
});

test('AC-2 TC-PROD-001 list, case-insensitive search, category filter and detail', async ({ request }) => {
  const token = await admin(request);
  const item = await product(request, token);
  try {
    const list = await request.get('/api/products/');
    expect(list.status()).toBe(200);
    expect((await list.json()).some(p => p.id === item.id)).toBe(true);
    const found = await request.get('/api/products/', { params: { search: item.name.toLowerCase(), category: item.category } });
    expect(found.status()).toBe(200);
    expect((await found.json()).map(p => p.id)).toContain(item.id);
    const excluded = await request.get('/api/products/', { params: { search: item.name, category: 'not-this-category' } });
    expect(await excluded.json()).toEqual([]);
    const detail = await request.get(`/api/products/${item.id}`);
    expect(detail.status()).toBe(200);
    expect(await detail.json()).toMatchObject({ id: item.id, name: item.name, price: 12.5, stock: 6 });
  } finally {
    await request.delete(`/api/products/${item.id}`, { headers: headers(token) });
  }
  expect((await request.get(`/api/products/${item.id}`)).status()).toBe(404);
});

test('AC-2 TC-PROD-002 admin creates, edits and deletes; normal user cannot mutate', async ({ request }) => {
  const token = await admin(request);
  const customer = await account(request);
  const item = await product(request, token);
  try {
    for (const [method, path, data] of [
      ['post', '/api/products/', { name: `blocked ${unique()}`, price: 1 }],
      ['put', `/api/products/${item.id}`, { stock: 99 }],
      ['delete', `/api/products/${item.id}`],
      ['get', '/api/orders/admin/all'],
    ]) {
      const response = await request[method](path, { headers: headers(customer.token), ...(data ? { data } : {}) });
      expect(response.status(), `${method.toUpperCase()} ${path}`).toBe(403);
    }
    const updated = await request.put(`/api/products/${item.id}`, { headers: headers(token), data: { stock: 0, price: 0.01 } });
    expect(updated.status()).toBe(200);
    expect(await updated.json()).toMatchObject({ id: item.id, stock: 0, price: 0.01 });
    expect(await (await request.get(`/api/products/${item.id}`)).json()).toMatchObject({ stock: 0, price: 0.01 });
  } finally {
    const removed = await request.delete(`/api/products/${item.id}`, { headers: headers(token) });
    expect(removed.status()).toBe(204);
  }
  expect((await request.get(`/api/products/${item.id}`)).status()).toBe(404);
});

test('AC-3 TC-CART-001 add, update quantity, remove and clear to empty', async ({ request }) => {
  const token = await admin(request);
  const customer = await account(request);
  const item = await product(request, token);
  const auth = headers(customer.token);
  try {
    const empty = await request.get('/api/cart/', { headers: auth });
    expect(empty.status()).toBe(200);
    expect((await empty.json()).items).toEqual([]);
    const added = await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 1 } });
    expect(added.status()).toBe(200);
    const cartItem = (await added.json()).items.find(i => i.product_id === item.id);
    expect(cartItem).toMatchObject({ quantity: 1, product: { id: item.id } });
    const update = await request.put(`/api/cart/items/${cartItem.id}`, { headers: auth, data: { quantity: 2 } });
    expect(update.status()).toBe(200);
    expect((await update.json()).items[0].quantity).toBe(2);
    const removed = await request.delete(`/api/cart/items/${cartItem.id}`, { headers: auth });
    expect(removed.status()).toBe(200);
    expect((await removed.json()).items).toEqual([]);
    await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 1 } });
    const cleared = await request.delete('/api/cart/', { headers: auth });
    expect(cleared.status()).toBe(204);
    expect((await (await request.get('/api/cart/', { headers: auth })).json()).items).toEqual([]);
  } finally {
    await request.delete('/api/cart/', { headers: auth });
    await request.delete(`/api/products/${item.id}`, { headers: headers(token) });
  }
});

test('AC-3 TC-CART-002 invalid quantity and excessive stock do not alter cart', async ({ request }) => {
  const token = await admin(request);
  const customer = await account(request);
  const item = await product(request, token, { stock: 1 });
  const auth = headers(customer.token);
  try {
    const zero = await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 0 } });
    expect(zero.status()).toBe(422);
    const aboveStock = await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 2 } });
    expect(aboveStock.status()).toBe(400);
    expect((await (await request.get('/api/cart/', { headers: auth })).json()).items).toEqual([]);
    const added = await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 1 } });
    expect(added.status()).toBe(200);
    const cartItem = (await added.json()).items[0];
    const update = await request.put(`/api/cart/items/${cartItem.id}`, { headers: auth, data: { quantity: 2 } });
    expect(update.status()).toBe(400);
    expect((await (await request.get('/api/cart/', { headers: auth })).json()).items[0].quantity).toBe(1);
    const repeat = await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 1 } });
    expect(repeat.status()).toBe(400);
    expect((await (await request.get('/api/cart/', { headers: auth })).json()).items[0].quantity).toBe(1);
  } finally {
    await request.delete('/api/cart/', { headers: auth });
    await request.delete(`/api/products/${item.id}`, { headers: headers(token) });
  }
});

test('AC-4 AC-5 TC-ORDER-001 checkout empties cart, reduces stock, appears in own and admin history', async ({ request }) => {
  const token = await admin(request);
  const buyer = await account(request);
  const stranger = await account(request);
  const item = await product(request, token, { stock: 5, price: 10.5 });
  const auth = headers(buyer.token);
  // No order-deletion API: this test requires a disposable database, not a shared installation.
  const before = await request.post('/api/orders/', { headers: auth, data: {} });
  expect(before.status()).toBe(400);
  const added = await request.post('/api/cart/items', { headers: auth, data: { product_id: item.id, quantity: 2 } });
  expect(added.status()).toBe(200);
  const ordered = await request.post('/api/orders/', { headers: auth, data: {} });
  expect(ordered.status()).toBe(201);
  const order = await ordered.json();
  expect(order).toMatchObject({ user_id: buyer.user.id, status: 'pending', total_amount: 21, items: [expect.objectContaining({ product_id: item.id, quantity: 2, price: 10.5 })] });
  expect((await (await request.get('/api/cart/', { headers: auth })).json()).items).toEqual([]);
  expect((await (await request.get(`/api/products/${item.id}`)).json()).stock).toBe(3);
  const mine = await request.get('/api/orders/', { headers: auth });
  expect(mine.status()).toBe(200);
  expect((await mine.json()).map(o => o.id)).toContain(order.id);
  const ownDetail = await request.get(`/api/orders/${order.id}`, { headers: auth });
  expect(ownDetail.status()).toBe(200);
  expect(await ownDetail.json()).toMatchObject({ id: order.id, user_id: buyer.user.id });
  const strangerHistory = await request.get('/api/orders/', { headers: headers(stranger.token) });
  expect(strangerHistory.status()).toBe(200);
  expect((await strangerHistory.json()).map(o => o.id)).not.toContain(order.id);
  const other = await request.get(`/api/orders/${order.id}`, { headers: headers(stranger.token) });
  expect(other.status()).toBe(404);
  const all = await request.get('/api/orders/admin/all', { headers: headers(token) });
  expect(all.status()).toBe(200);
  expect((await all.json()).map(o => o.id)).toContain(order.id);
});
