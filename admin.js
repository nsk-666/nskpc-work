'use strict';

const $ = id => document.getElementById(id);
let products = [];
let orders = [];
let statuses = [];
let nextOrder = null;
let productBeingEdited = null;
let orderBeingEdited = null;

function message(id, value = '') {
  const element = $(id);
  element.textContent = value;
  element.hidden = !value;
}

function showLogin(error = '') {
  $('adminLoading').hidden = true;
  $('adminLogin').hidden = false;
  $('adminWorkspace').hidden = true;
  $('adminLogout').hidden = true;
  $('adminProducts').replaceChildren();
  $('adminOrders').replaceChildren();
  $('orderDetails').replaceChildren();
  $('productEditor').close();
  $('orderEditor').close();
  products = [];
  orders = [];
  message('adminLoginMessage', error);
}

async function adminApi(path, options) {
  try {
    return await api('/api/admin' + path, options);
  } catch (error) {
    if (error.status === 401) {
      clearSession();
      localStorage.removeItem('nskpc_cart');
      showLogin('Сеанс завершён. Войдите снова.');
    } else if (error.status === 403) {
      showLogin('Войдите под аккаунтом администратора.');
    }
    throw error;
  }
}

function renderProducts() {
  $('adminProducts').innerHTML = products.length ? products.map(product => `
    <tr>
      <td><strong>${escapeHtml(product.name)}</strong></td><td>${escapeHtml(product.category)}</td>
      <td>${money(product.price)}</td><td><span class="product-state" data-active="${product.active}">${product.active ? 'Виден' : 'Скрыт'}</span></td>
      <td><button type="button" data-edit-product="${product.id}">Изменить</button></td>
    </tr>`).join('') : '<tr><td colspan="5">Товаров пока нет.</td></tr>';
}

function renderOrders() {
  $('adminOrders').innerHTML = orders.length ? orders.map(order => `
    <tr>
      <td><strong>№${order.id}</strong><small>${escapeHtml(order.created_at.slice(0, 10))}</small></td>
      <td>${escapeHtml(order.customer_name || '—')}</td><td>${escapeHtml(order.delivery_method || '—')}</td>
      <td>${escapeHtml(order.status)}</td><td>${money(order.total)}</td>
      <td><button type="button" data-view-order="${order.id}">Открыть</button></td>
    </tr>`).join('') : '<tr><td colspan="6">Заказов пока нет.</td></tr>';
  $('moreOrders').hidden = nextOrder === null;
}

async function loadOrders(before = null) {
  const result = await adminApi('/orders' + (before ? '?before=' + before : ''));
  orders = before ? orders.concat(result.orders) : result.orders;
  statuses = result.statuses;
  nextOrder = result.next;
  renderOrders();
}

async function openSection(section) {
  const viewingOrders = section === 'orders';
  $('productsPanel').hidden = viewingOrders;
  $('ordersPanel').hidden = !viewingOrders;
  $('productsNav').setAttribute('aria-pressed', String(!viewingOrders));
  $('ordersNav').setAttribute('aria-pressed', String(viewingOrders));
  message('workspaceMessage');
  try {
    if (viewingOrders) await loadOrders();
    else {
      products = await adminApi('/products');
      renderProducts();
    }
  } catch (error) {
    message('workspaceMessage', error.message);
  }
}

function showWorkspace() {
  $('adminLoading').hidden = true;
  $('adminLogin').hidden = true;
  $('adminWorkspace').hidden = false;
  $('adminLogout').hidden = false;
  return openSection('products');
}

function editProduct(product) {
  const form = $('productForm');
  form.reset();
  form.querySelector('details').open = false;
  productBeingEdited = product || null;
  $('productEditorTitle').textContent = product ? 'Изменить товар' : 'Добавить товар';
  if (product) {
    for (const [field, value] of Object.entries(product)) {
      const input = form.elements.namedItem(field);
      if (!input) continue;
      if (field === 'active') input.checked = Boolean(value);
      else input.value = value ?? '';
    }
  }
  message('productMessage');
  $('productEditor').showModal();
  form.elements.namedItem('name').focus();
}

function editOrder(order) {
  orderBeingEdited = order.id;
  $('orderTitle').textContent = 'Заказ №' + order.id;
  const details = [
    ['Покупатель', order.customer_name], ['Телефон', order.customer_phone], ['Почта', order.customer_email],
    ['Получение', order.delivery_method], ['Адрес', order.delivery_address],
    ['Оплата', order.payment_method], ['Комментарий', order.customer_comment], ['Сумма', money(order.total)]
  ];
  $('orderDetails').innerHTML = `
    <dl>${details.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value || '—')}</dd>`).join('')}</dl>
    <ul>${order.items.map(item => `<li>${escapeHtml(item.product_name)} × ${item.quantity} · ${money(item.unit_price)} за шт.</li>`).join('')}</ul>`;
  const select = $('orderForm').elements.namedItem('status');
  const choices = statuses.includes(order.status) ? statuses : [order.status, ...statuses];
  select.replaceChildren(...choices.map(status => new Option(status)));
  select.value = order.status;
  message('orderMessage');
  $('orderEditor').showModal();
}

$('adminLoginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  message('adminLoginMessage');
  try {
    const body = Object.fromEntries(new FormData(form));
    const session = await api('/api/login', { method: 'POST', body });
    if (session.user.role !== 'admin') {
      throw new Error('Войдите под аккаунтом администратора.');
    }
    if (localStorage.getItem('nskpc_token')) localStorage.removeItem('nskpc_cart');
    saveSession(session);
    form.reset();
    await showWorkspace();
  } catch (error) {
    message('adminLoginMessage', error.message);
  } finally {
    button.disabled = false;
  }
});

$('adminLogout').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } catch (error) {
    if (error.status !== 401) {
      message('workspaceMessage', error.message);
      return;
    }
  }
  clearSession();
  localStorage.removeItem('nskpc_cart');
  showLogin();
});

$('productsNav').addEventListener('click', () => openSection('products'));
$('ordersNav').addEventListener('click', () => openSection('orders'));
$('refreshOrders').addEventListener('click', () => openSection('orders'));
$('moreOrders').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await loadOrders(nextOrder);
  } catch (error) {
    message('workspaceMessage', error.message);
  } finally {
    button.disabled = false;
  }
});
$('newProduct').addEventListener('click', () => editProduct(null));
$('adminProducts').addEventListener('click', event => {
  const button = event.target.closest('[data-edit-product]');
  if (button) editProduct(products.find(product => product.id === Number(button.dataset.editProduct)));
});
$('adminOrders').addEventListener('click', async event => {
  const button = event.target.closest('[data-view-order]');
  if (!button) return;
  button.disabled = true;
  try {
    editOrder(await adminApi('/orders/' + button.dataset.viewOrder));
  } catch (error) {
    message('workspaceMessage', error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll('[data-dismiss]').forEach(button => {
  button.addEventListener('click', () => $(button.dataset.dismiss).close());
});

$('productForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const body = Object.fromEntries(new FormData(form));
  body.price = form.elements.namedItem('price').valueAsNumber;
  body.active = form.elements.namedItem('active').checked;
  body.icon = productBeingEdited?.icon || '▣';
  const id = productBeingEdited?.id;
  button.disabled = true;
  try {
    const product = await adminApi(id ? '/products/' + id : '/products', { method: id ? 'PUT' : 'POST', body });
    if (id) products = products.map(item => item.id === id ? product : item);
    else products.push(product);
    renderProducts();
    $('productEditor').close();
    message('workspaceMessage', 'Товар сохранён.');
  } catch (error) {
    message('productMessage', error.message);
  } finally {
    button.disabled = false;
  }
});

$('orderForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  const body = Object.fromEntries(new FormData(form));
  button.disabled = true;
  try {
    const { id, status } = await adminApi('/orders/' + orderBeingEdited, { method: 'PATCH', body });
    orders = orders.map(order => order.id === id ? { ...order, status } : order);
    renderOrders();
    $('orderEditor').close();
    message('workspaceMessage', 'Статус заказа обновлён.');
  } catch (error) {
    message('orderMessage', error.message);
  } finally {
    button.disabled = false;
  }
});

async function startAdmin() {
  if (!localStorage.getItem('nskpc_token')) {
    showLogin();
    return;
  }
  try {
    const user = await api('/api/account');
    if (user.role === 'admin') await showWorkspace();
    else showLogin('Войдите под аккаунтом администратора.');
  } catch (error) {
    if (error.status === 401) clearSession();
    showLogin(error.status === 401 ? '' : error.message);
  }
}

startAdmin();
