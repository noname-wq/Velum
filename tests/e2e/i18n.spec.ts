/// <reference types="chrome" />
import { expect, test } from './fixtures';
import { readJson, serve } from './helpers';

const setLanguage = (sw: import('@playwright/test').Worker, language: string) =>
  sw.evaluate(async (language) => {
    const { settings } = (await chrome.storage.local.get('settings')) as { settings?: Record<string, unknown> };
    await chrome.storage.local.set({ settings: { ...settings, language } });
  }, language);

test('the manifest and its texts come from the locale files', () => {
  const manifest = readJson<{ name: string; default_locale: string }>('manifest.json');
  expect(manifest).toMatchObject({ name: '__MSG_extName__', default_locale: 'en' });
  expect(readJson<Record<string, unknown>>('_locales/uk/messages.json')).toHaveProperty('extName');
});

test('the language switch in Settings reloads the dashboard in Ukrainian and back', async ({ context, sw }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/settings`);
  await page.getByRole('combobox', { name: 'Language' }).selectOption({ label: 'Українська' });
  await expect(page.getByRole('heading', { name: 'Мова' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'uk');
  expect(await sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { language?: string }).language)).toBe('uk');

  await page.getByRole('combobox', { name: 'Мова' }).selectOption({ label: 'English' });
  await expect(page.getByRole('heading', { name: 'Language' })).toBeVisible();

  // A language with a region in its name (the folder is `pt_BR`).
  await page.getByRole('combobox', { name: 'Language' }).selectOption({ label: 'Português (Brasil)' });
  await expect(page.getByRole('heading', { name: 'Idioma', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
});

test('the dashboard, its command palette and the request log speak Ukrainian', async ({ context, sw }) => {
  await setLanguage(sw, 'uk');
  const id = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/lists`);
  await expect(page.getByRole('heading', { name: 'Списки фільтрів' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Розділи' }).getByRole('link', { name: 'Журнал запитів' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Увімкнути EasyList' })).toBeVisible();
  await expect(page.getByText('Прибирає скрипти стеження, вебжучки та маячки аналітики.')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Увімкнути Українська' })).toBeVisible();

  // Filter lint and catalogue tweaks.
  await page.goto(`chrome-extension://${id}/dashboard.html#/rules`);
  await page.getByRole('textbox', { name: 'Мої фільтри' }).fill('example.com#$#body { color: red }');
  await expect(page.getByText('Вставлення CSS (#$#) не підтримується; скористайтеся :style() або :remove()').first()).toBeVisible();
  await page.goto(`chrome-extension://${id}/dashboard.html#/tweaks`);
  await expect(page.getByRole('heading', { name: 'Подразники на всіх сайтах' })).toBeVisible();
  await expect(page.getByText('Приховувати коментарі')).toBeVisible();
  await page.goto(`chrome-extension://${id}/dashboard.html#/lists`);

  await page.getByRole('button', { name: 'Пошук' }).click();
  const palette = page.getByRole('dialog', { name: 'Командна палітра' });
  await palette.getByRole('combobox').fill('очищати');
  await expect(palette.getByRole('option').first()).toContainText('Очищати посилання');
  await page.keyboard.press('Escape');

  await page.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  await expect(page.getByRole('heading', { name: 'Типовий рівень захисту' })).toBeVisible();
  await expect(page.getByText('Прибирає з адрес мітки стеження, як-от utm_source, fbclid і gclid')).toBeVisible();

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/devtools-panel.html?tab=999999`);
  await expect(panel.getByText('Поки нічого не записано')).toBeVisible();
});

test('the popup and the warning page speak the chosen language', async ({ context, sw }) => {
  await setLanguage(sw, 'uk');
  const id = new URL(sw.url()).host;
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  // Opened as a tab, the popup sees its own page: not a site Velum filters.
  await expect(popup.getByText('Тут нічого фільтрувати')).toBeVisible();

  const warning = await context.newPage();
  await warning.goto(`chrome-extension://${id}/warning.html#https://bad.example.com/`);
  await expect(warning.getByRole('heading', { name: 'Цей сайт може бути небезпечним' })).toBeVisible();
  await expect(warning.getByRole('button', { name: 'Усе одно продовжити' })).toBeHidden(); // inside “Докладніше”
  await expect(warning).toHaveTitle('Небезпечний сайт заблоковано: bad.example.com · Velum');
});

test('the element zapper shows the text the popup hands it', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, 'https://zapper-uk.velum.test/', '<!doctype html><p class="promo">promo</p>');
  await page.goto('https://zapper-uk.velum.test/');
  const file = readJson<Record<string, { message: string }>>('_locales/uk/messages.json');
  const messages = Object.fromEntries(Object.entries(file).filter(([k]) => k.startsWith('zapper_')).map(([k, v]) => [k, v.message]));
  await sw.evaluate(async (messages) => {
    const [tab] = await chrome.tabs.query({ url: 'https://zapper-uk.velum.test/*' });
    const target = { tabId: tab!.id!, frameIds: [0] };
    await chrome.scripting.executeScript({
      target,
      func: (t: unknown) => void ((globalThis as { __velumZapperText?: unknown }).__velumZapperText = t),
      args: [{ locale: 'uk', messages }],
    });
    await chrome.scripting.executeScript({ target, files: ['/zapper.js'] });
  }, messages);
  const panel = page.getByRole('dialog', { name: 'Velum: сховати елемент' });
  await expect(panel.getByText('Ще нічого не приховано')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Готово' })).toBeVisible();
});
