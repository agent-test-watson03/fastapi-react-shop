const { test, expect } = require('playwright/test');

const initial = { id: 101, name: 'QA Lamp', description: 'Test lamp', category: 'Lighting', price: 12.5, stock: 5, image_url: null, created_at: '2026-01-01T00:00:00Z' };

// Mock only the app's own API. This exercises the rendered frontend without a live backend.
async function mockShop(page, { admin = false, signedIn = false } = {}) {
  const user = { id: 11, email: 'qa@example.invalid', username: 'qa', is_admin: admin, created_at: '2026-01-01T00:00:00Z' };
  const products = [initial, { ...initial, id: 102, name: 'QA Cable', category: 'Accessories', stock: 0 }];
  let cart = { id: 1, user_id: user.id, items: [] };
  let orders = admin ? [{ id: 301, user_id: user.id, status: 'pending', total_amount: 12.5, created_at: initial.created_at, items: [] }] : [];
  const requests = [];
  if (signedIn) await page.addInitScript(() => localStorage.setItem('token', 'local-mock-token'));
  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const data = req.postDataJSON() || {};
    requests.push(`${method} ${path}`);
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/register' && method === 'POST') return json({ ...user, email: data.email, username: data.username }, 201);
    if (path === '/api/auth/login' && method === 'POST') return data.email !== user.email || data.password !== 'correct' ? json({ detail: 'Invalid credentials' }, 401) : json({ access_token: 'local-mock-token', token_type: 'bearer' });
    if (path === '/api/auth/me') return req.headers().authorization === 'Bearer local-mock-token' ? json(user) : json({ detail: 'Not authenticated' }, 401);
    if (path === '/api/products/' && method === 'GET') return json(products.filter(p => (!url.searchParams.get('category') || p.category === url.searchParams.get('category')) && (!url.searchParams.get('search') || p.name.toLowerCase().includes(url.searchParams.get('search').toLowerCase()))));
    if (path === '/api/products/' && method === 'POST') {
      const p = { ...data, id: 103, created_at: initial.created_at };
      products.push(p);
      return json(p, 201);
    }
    if (/^\/api\/products\/\d+$/.test(path) && method === 'PUT') {
      const p = products.find(v => path.endsWith(`/${v.id}`));
      Object.assign(p, data);
      return json(p);
    }
    if (/^\/api\/products\/\d+$/.test(path) && method === 'DELETE') {
      products.splice(products.findIndex(p => path.endsWith(`/${p.id}`)), 1);
      return route.fulfill({ status: 204, body: '' });
    }
    if (path === '/api/cart/' && method === 'GET') return json(cart);
    if (path === '/api/cart/items' && method === 'POST') {
      cart.items.push({ id: 201, product_id: data.product_id, quantity: data.quantity, product: products.find(p => p.id === data.product_id) });
      return json(cart);
    }
    if (/^\/api\/cart\/items\/\d+$/.test(path) && method === 'PUT') {
      cart.items[0].quantity = data.quantity;
      return json(cart);
    }
    if (/^\/api\/cart\/items\/\d+$/.test(path) && method === 'DELETE') {
      cart.items = [];
      return json(cart);
    }
    if (path === '/api/orders/' && method === 'POST') {
      const order = { id: 301, user_id: user.id, status: 'pending', total_amount: cart.items.reduce((sum, item) => sum + item.product.price * item.quantity, 0), created_at: initial.created_at, items: cart.items.map(item => ({ id: 401, quantity: item.quantity, price: item.product.price, product: item.product })) };
      orders.push(order);
      cart = { ...cart, items: [] };
      return json(order, 201);
    }
    if (path === '/api/orders/' && method === 'GET') return json(orders);
    if (path === '/api/orders/admin/all') return json(orders);
    return json({ detail: `Unexpected mock request ${method} ${path}` }, 501);
  });
  return { products, requests, getOrders: () => orders };
}

test('AC-1 TC-UI-AUTH-001 guest cannot access cart, orders or admin page', async ({ page }) => {
  await mockShop(page);
  await page.goto('/cart');
  await expect(page.getByText('Please login to view your cart')).toBeVisible();
  await page.goto('/orders');
  await expect(page.getByText('Please login to view your orders')).toBeVisible();
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Access Denied' })).toBeVisible();
});

test('AC-1 TC-UI-AUTH-002 login error and success navigate correctly', async ({ page }) => {
  const shop = await mockShop(page);
  await page.goto('/login');
  // The visible labels have no htmlFor/id binding; use native input attributes.
  await page.locator('form input[type=email]').fill('qa@example.invalid');
  await page.locator('form input[type=password]').fill('invalid');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.getByText('Invalid credentials')).toBeVisible();
  await page.locator('form input[type=password]').fill('correct');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/products$/);
  await expect(page.getByRole('link', { name: 'Cart' })).toBeVisible();
  expect(shop.requests).toContain('GET /api/auth/me');
});

test('AC-1 TC-UI-AUTH-003 registration confirms and returns to login', async ({ page }) => {
  await mockShop(page);
  await page.goto('/register');
  const fields = page.locator('form input');
  await fields.nth(0).fill('new@example.invalid');
  await fields.nth(1).fill('new_user');
  await fields.nth(2).fill('password');
  await fields.nth(3).fill('password');
  page.on('dialog', dialog => {
    expect(dialog.message()).toBe('Registration successful! Please login.');
    dialog.accept();
  });
  await page.getByRole('button', { name: 'Sign Up' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('AC-2 TC-UI-PROD-001 search and category filter show matching products', async ({ page }) => {
  const shop = await mockShop(page);
  await page.goto('/products');
  await expect(page.getByRole('heading', { name: 'QA Lamp' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'QA Cable' })).toBeVisible();
  await page.getByPlaceholder('Search products...').fill('lamp');
  await expect(page.getByRole('heading', { name: 'QA Cable' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'QA Lamp' })).toBeVisible();
  await page.getByPlaceholder('Search products...').fill('');
  // The select label is not associated with the control.
  await page.locator('select').selectOption('Lighting');
  await expect(page.getByRole('heading', { name: 'QA Cable' })).toHaveCount(0);
  expect(shop.requests).toContain('GET /api/products/');
});

test('AC-2 TC-UI-PROD-002 View opens product details', async ({ page }) => {
  await mockShop(page);
  await page.goto('/products');
  const card = page.getByRole('heading', { name: 'QA Lamp' }).locator('..').locator('..');
  await card.getByRole('link', { name: 'View' }).click();
  await expect(page).toHaveURL(/\/products\/101$/);
  await expect(page.getByRole('heading', { name: 'QA Lamp' })).toBeVisible();
});

test('AC-3 AC-4 TC-UI-CHECKOUT-001 cart add, quantity, checkout and history', async ({ page }) => {
  const shop = await mockShop(page, { signedIn: true });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/products');
  await expect(page.getByRole('heading', { name: 'QA Lamp' })).toBeVisible();
  await page.getByRole('heading', { name: 'QA Lamp' }).locator('..').locator('..').getByRole('button', { name: 'Add to Cart' }).click();
  await page.getByRole('link', { name: /Cart/ }).click();
  await expect(page.getByRole('heading', { name: 'Shopping Cart' })).toBeVisible();
  await page.getByRole('button', { name: '+' }).click();
  await expect(page.getByText('$25.00').first()).toBeVisible();
  await page.getByRole('button', { name: 'Proceed to Checkout' }).click();
  await expect(page).toHaveURL(/\/orders$/);
  await expect(page.getByRole('heading', { name: 'Order #301' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Cart/ })).toHaveText('Cart');
  expect(shop.getOrders()[0].items[0].quantity).toBe(2);
});

test('AC-5 TC-UI-ADMIN-002 signed-in customer cannot see dashboard or admin data', async ({ page }) => {
  const shop = await mockShop(page, { signedIn: true });
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Access Denied' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Product' })).toHaveCount(0);
  expect(shop.requests).not.toContain('GET /api/orders/admin/all');
});

test('AC-5 TC-UI-ADMIN-001 admin creates, edits and deletes product and sees orders', async ({ page }) => {
  const shop = await mockShop(page, { admin: true, signedIn: true });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeVisible();
  await page.getByRole('button', { name: 'Add Product' }).click();
  await page.getByPlaceholder('Product Name').fill('QA New Product');
  await page.getByPlaceholder('Price').fill('9.99');
  await page.getByPlaceholder('Stock').fill('3');
  await page.getByRole('button', { name: 'Create' }).click();
  const row = page.getByRole('row').filter({ hasText: 'QA New Product' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Edit' }).click();
  await page.getByPlaceholder('Stock').fill('4');
  await page.getByRole('button', { name: 'Update' }).click();
  await expect(row).toContainText('4');
  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Orders', exact: true }).click();
  await expect(page.getByText('Order #301')).toBeVisible();
  expect(shop.requests).toContain('GET /api/orders/admin/all');
});
