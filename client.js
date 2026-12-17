'use strict';

async function api(url, { method = 'GET', body } = {}) {
  const headers = {};
  const token = localStorage.getItem('nskpc_token');
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Ошибка соединения с сервером.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function saveSession({ token, user }) {
  localStorage.setItem('nskpc_token', token);
  localStorage.setItem('nskpc_current_user', JSON.stringify(user));
}

function clearSession() {
  localStorage.removeItem('nskpc_token');
  localStorage.removeItem('nskpc_current_user');
}

const money = amount => new Intl.NumberFormat('ru-RU').format(amount) + ' ₽';

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
}
