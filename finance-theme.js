'use strict';
(() => {
  const key = 'astra-markets-appearance';
  const choice = value => value === 'dark' ? 'dark' : 'light';
  let preference = 'light';
  try { preference = choice(localStorage.getItem(key)); } catch (_) {}

  function setPreference(next) {
    preference = choice(next);
    try { localStorage.setItem(key, preference); } catch (_) {}
    apply();
  }

  function apply() {
    const dark = preference === 'dark';
    document.documentElement.dataset.financeTheme = dark ? 'dark' : 'light';
    const bar = document.querySelector('meta[name="theme-color"]');
    if (bar) {
      bar.dataset.lightColor ??= bar.content;
      bar.content = dark ? '#101820' : bar.dataset.lightColor;
    }
    for (const select of document.querySelectorAll('[data-finance-appearance]')) {
      select.value = preference;
    }
    for (const toggle of document.querySelectorAll('[data-finance-theme-toggle]')) {
      toggle.setAttribute('aria-checked', String(dark));
      toggle.dataset.themeState = dark ? 'dark' : 'light';
      const label = dark ? '切换浅色主题（当前：深色）' : '切换深色主题（当前：浅色）';
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
    }
  }

  apply();
  window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage || (event.key !== key && event.key !== null)) return;
    preference = choice(event.newValue);
    apply();
  });
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    for (const select of document.querySelectorAll('[data-finance-appearance]')) {
      select.addEventListener('change', () => setPreference(select.value));
    }
    for (const toggle of document.querySelectorAll('[data-finance-theme-toggle]')) {
      toggle.addEventListener('click', () => setPreference(preference === 'dark' ? 'light' : 'dark'));
    }
  });
})();
