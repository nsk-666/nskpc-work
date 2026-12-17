'use strict';

const $ = id => document.getElementById(id);
const pageSize = 8;
let products = [];
let catalogError = '';
let activeCategory = 'Все товары';
let currentPage = 1;
let cart = readCart();
let currentUser = null;
let accountMode = 'login';
let toastTimer;
const pendingCartChanges = new Map();

function readCart() {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem('nskpc_cart') || '{}'))
      .filter(([id, quantity]) => /^[1-9][0-9]*$/.test(id) && Number.isInteger(quantity) && quantity > 0 && quantity <= 99));
  } catch {
    return {};
  }
}
function saveCart() {
  localStorage.setItem('nskpc_cart', JSON.stringify(cart));
}
function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2300);
}
function productImage(product, lazy = false) {
  const icon = '<span class="visual-icon"' + (product.image ? ' hidden' : '') + '>' + escapeHtml(product.icon || '▣') + '</span>';
  if (!product.image) return icon;
  return '<img src="' + escapeHtml(product.image) + '" alt="' + escapeHtml(product.name) + '" data-product-image' +
    (lazy ? ' loading="lazy"' : '') + '>' + icon;
}
document.addEventListener('error', event => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.hasAttribute('data-product-image')) {
    image.nextElementSibling.hidden = false;
    image.remove();
  }
}, true);

function renderProducts() {
  const query = $('searchInput').value.trim().toLowerCase();
  const matches = products.filter(product =>
    (activeCategory === 'Все товары' || product.category === activeCategory) &&
    [product.name, product.category, product.specs].join(' ').toLowerCase().includes(query));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  currentPage = Math.min(currentPage, pages);
  const visible = matches.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  $('productGrid').innerHTML = visible.map(product => `
    <article class="product-card" data-details="${product.id}" tabindex="0" aria-label="Подробнее о товаре ${escapeHtml(product.name)}">
      <div class="product-visual">${productImage(product, true)}${product.label ? `<span class="product-label">${escapeHtml(product.label)}</span>` : ''}</div>
      <h3>${escapeHtml(product.name)}</h3><div class="specs">${escapeHtml(product.specs)}</div>
      <div class="product-bottom"><span class="price">${money(product.price)}</span><button class="add-btn" data-add="${product.id}">+ В корзину</button></div>
    </article>`).join('');
  $('emptyState').hidden = matches.length > 0;
  $('emptyState').textContent = catalogError || 'По вашему запросу ничего не найдено. Попробуйте изменить поиск.';
  const pager = $('pagination');
  pager.hidden = pages <= 1;
  pager.innerHTML = pages > 1 ? `<button data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>← Назад</button><span>Страница ${currentPage} из ${pages}</span><button data-page="${currentPage + 1}" ${currentPage === pages ? 'disabled' : ''}>Далее →</button>` : '';
  document.querySelectorAll('.filter').forEach(button => button.classList.toggle('active', button.dataset.category === activeCategory));
}
function cartEntries() {
  return products.filter(product => cart[product.id] > 0);
}
function cartTotal(entries) {
  return entries.reduce((sum, product) => sum + product.price * cart[product.id], 0);
}
function updateCartCount() {
  $('cartCount').textContent = cartEntries().reduce((sum, product) => sum + cart[product.id], 0);
}
function setCart(entries) {
  cart = Object.fromEntries(entries.map(({ id, quantity }) => [id, quantity]));
  saveCart();
  updateCartCount();
}
async function changeQuantity(id, delta) {
  const previous = pendingCartChanges.get(id);
  const change = Promise.resolve(previous).then(() => saveQuantity(id, (cart[id] || 0) + delta));
  pendingCartChanges.set(id, change);
  try {
    return await change;
  } finally {
    if (pendingCartChanges.get(id) === change) pendingCartChanges.delete(id);
  }
}
async function saveQuantity(id, quantity) {
  if (quantity > 99) {
    showToast('Максимум 99 единиц одного товара.');
    return false;
  }
  if (currentUser) {
    try {
      await api('/api/cart/' + id, { method: 'PUT', body: { quantity: Math.max(0, quantity) } });
    } catch (error) {
      showToast(error.message);
      return false;
    }
  }
  if (quantity > 0) cart[id] = quantity;
  else delete cart[id];
  saveCart();
  updateCartCount();
  return true;
}
async function addToCart(id) {
  const product = products.find(item => item.id === id);
  if (product && await changeQuantity(id, 1)) {
    showToast('✓ ' + product.name + ' добавлен в корзину');
  }
}
function renderCart() {
  const entries = cartEntries();
  $('cartItems').innerHTML = entries.length ? entries.map(product => `
    <div class="cart-row">
      <div class="mini-icon">${productImage(product)}</div>
      <div class="cart-info"><b>${escapeHtml(product.name)}</b><small>${money(product.price)} за шт.</small></div>
      <div class="quantity"><button data-qty="${product.id}" data-delta="-1" aria-label="Уменьшить количество">−</button><span>${cart[product.id]}</span><button data-qty="${product.id}" data-delta="1" aria-label="Увеличить количество">+</button></div>
    </div>`).join('') : '<p class="modal-note">Корзина пока пуста. Добавьте товары из каталога.</p>';
  $('cartTotal').textContent = money(cartTotal(entries));
  $('checkoutBtn').disabled = entries.length === 0;
  $('checkoutMessage').textContent = '';
}
function openModal(id) {
  $(id).hidden = false;
}
function closeModal(id) {
  $(id).hidden = true;
}
function setAccountMode(mode) {
  accountMode = mode;
  const registering = mode === 'register';
  document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab.dataset.mode === mode));
  $('accountTitle').textContent = registering ? 'Создание аккаунта' : 'Вход в аккаунт';
  $('nameLabel').hidden = !registering;
  $('nameInput').required = registering;
  $('accountSubmit').textContent = registering ? 'Зарегистрироваться' : 'Войти';
  $('accountMessage').textContent = '';
  $('passwordInput').autocomplete = registering ? 'new-password' : 'current-password';
}
function refreshAccount() {
  $('accountBtn').textContent = currentUser?.name || 'Войти';
  $('accountTabs').hidden = Boolean(currentUser);
  $('accountForm').hidden = Boolean(currentUser);
  $('logoutBtn').hidden = !currentUser;
  $('storeAdminLink').hidden = currentUser?.role !== 'admin';
  if (currentUser) {
    $('accountTitle').textContent = 'Ваш аккаунт';
    $('accountMessage').textContent = 'Вы вошли как ' + currentUser.email;
  } else {
    setAccountMode('login');
  }
}
function showProductDetails(id) {
  const product = products.find(item => item.id === id);
  if (!product) return;
  const specs = [
    ['Категория', product.category], ['Процессор', product.cpu], ['Видеокарта', product.gpu],
    ['Оперативная память', product.ram], ['Накопитель', product.storage],
    ['Материнская плата / платформа', product.motherboard], ['Питание', product.power], ['Гарантия', product.warranty]
  ].filter(([, value]) => value);
  $('productDetailContent').innerHTML = `
    <span class="eyebrow">КАРТОЧКА ТОВАРА</span>
    <div class="detail-layout">
      <div class="detail-visual">${productImage(product)}</div>
      <div class="detail-copy"><h2 id="detailTitle">${escapeHtml(product.name)}</h2><p>${escapeHtml(product.description)}</p><div class="detail-price">${money(product.price)}</div><button class="primary-btn" id="detailAddBtn">Добавить в корзину →</button></div>
    </div>
    <h3 class="spec-heading">Характеристики</h3>
    <div class="spec-table">${specs.map(([label, value]) => `<div class="spec-row"><span>${label}</span><b>${escapeHtml(value)}</b></div>`).join('')}</div>`;
  $('detailAddBtn').addEventListener('click', () => {
    addToCart(id);
    closeModal('productModal');
  });
  openModal('productModal');
}
function selectCategory(category) {
  activeCategory = category;
  currentPage = 1;
  renderProducts();
}
$('filters').addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (button) selectCategory(button.dataset.category);
});
document.querySelectorAll('.categories [data-category]').forEach(link => {
  link.addEventListener('click', () => selectCategory(link.dataset.category));
});
$('productGrid').addEventListener('click', event => {
  const add = event.target.closest('[data-add]');
  if (add) {
    addToCart(Number(add.dataset.add));
    return;
  }
  const card = event.target.closest('[data-details]');
  if (card) showProductDetails(Number(card.dataset.details));
});
$('productGrid').addEventListener('keydown', event => {
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-details]')) {
    event.preventDefault();
    showProductDetails(Number(event.target.dataset.details));
  }
});
$('searchInput').addEventListener('input', () => {
  currentPage = 1;
  renderProducts();
});
$('clearSearch').addEventListener('click', () => {
  $('searchInput').value = '';
  currentPage = 1;
  renderProducts();
  $('searchInput').focus();
});
$('pagination').addEventListener('click', event => {
  const button = event.target.closest('[data-page]');
  if (!button || button.disabled) return;
  currentPage = Number(button.dataset.page);
  renderProducts();
  $('catalog').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('accountBtn').addEventListener('click', () => {
  refreshAccount();
  openModal('accountModal');
});
$('cartBtn').addEventListener('click', () => {
  renderCart();
  openModal('cartModal');
});
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => closeModal(button.dataset.close)));
document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => setAccountMode(button.dataset.mode)));
document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
  backdrop.addEventListener('click', event => {
    if (event.target === backdrop) backdrop.hidden = true;
  });
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') document.querySelectorAll('.modal-backdrop').forEach(modal => { modal.hidden = true; });
});

$('accountForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('accountSubmit');
  const registering = accountMode === 'register';
  const body = { email: $('emailInput').value.trim(), password: $('passwordInput').value };
  if (registering) body.name = $('nameInput').value.trim();
  submit.disabled = true;
  try {
    const session = await api(registering ? '/api/register' : '/api/login', { method: 'POST', body });
    saveSession(session);
    currentUser = session.user;
    form.reset();
    refreshAccount();
    showToast(registering ? 'Аккаунт создан' : 'Вход выполнен');
  } catch (error) {
    $('accountMessage').textContent = error.message;
    return;
  } finally {
    submit.disabled = false;
  }
  try {
    const serverCart = await api('/api/cart');
    if (serverCart.length) {
      setCart(serverCart);
    } else {
      for (const product of cartEntries()) {
        await api('/api/cart/' + product.id, { method: 'PUT', body: { quantity: cart[product.id] } });
      }
    }
  } catch (error) {
    showToast('Корзина: ' + error.message);
  }
});
$('logoutBtn').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } catch (error) {
    if (error.status !== 401) {
      $('accountMessage').textContent = error.message;
      return;
    }
  }
  clearSession();
  currentUser = null;
  setCart([]);
  refreshAccount();
  showToast('Вы вышли из аккаунта');
});
$('cartItems').addEventListener('click', async event => {
  const button = event.target.closest('[data-qty]');
  if (!button) return;
  const id = Number(button.dataset.qty);
  button.disabled = true;
  if (await changeQuantity(id, Number(button.dataset.delta))) renderCart();
  else button.disabled = false;
});
$('deliveryMethod').addEventListener('change', () => {
  const courier = $('deliveryMethod').value === 'Курьер';
  $('deliveryAddressLabel').hidden = !courier;
  $('deliveryAddress').required = courier;
});
$('checkoutBtn').addEventListener('click', () => {
  if (!currentUser) {
    closeModal('cartModal');
    refreshAccount();
    openModal('accountModal');
    $('accountMessage').textContent = 'Для оформления заказа войдите или зарегистрируйтесь.';
    return;
  }
  $('checkoutName').value = currentUser.name;
  $('checkoutEmail').value = currentUser.email;
  $('checkoutFormMessage').textContent = '';
  const entries = cartEntries();
  $('checkoutSummaryItems').innerHTML = entries.map(product =>
    `<div class="checkout-summary-row"><span>${escapeHtml(product.name)} <small>× ${cart[product.id]}</small></span><b>${money(product.price * cart[product.id])}</b></div>`
  ).join('');
  $('checkoutSummaryTotal').textContent = money(cartTotal(entries));
  openModal('checkoutModal');
});
$('checkoutForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('placeOrderBtn');
  button.disabled = true;
  button.textContent = 'Сохраняем заказ…';
  try {
    const order = await api('/api/orders', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
    setCart([]);
    renderCart();
    closeModal('checkoutModal');
    closeModal('cartModal');
    showToast('Заказ №' + order.orderId + ' оформлен! Сумма: ' + money(order.total));
    form.reset();
    $('deliveryMethod').dispatchEvent(new Event('change'));
  } catch (error) {
    $('checkoutFormMessage').textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Подтвердить заказ';
  }
});

async function loadStore() {
  try {
    products = await api('/api/products');
    cart = Object.fromEntries(cartEntries().map(({ id }) => [id, cart[id]]));
    saveCart();
  } catch {
    catalogError = 'Каталог временно недоступен. Обновите страницу через несколько секунд.';
  }
  renderProducts();
  updateCartCount();
  if (!localStorage.getItem('nskpc_token')) return;
  try {
    [currentUser] = await Promise.all([
      api('/api/account'),
      api('/api/cart').then(setCart)
    ]);
  } catch (error) {
    if (error.status === 401) {
      clearSession();
      setCart([]);
    } else {
      showToast(error.message);
    }
  }
  refreshAccount();
}

loadStore();

