import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { I18nProvider, useI18n } from './I18nProvider';
import { getLoadedLocaleMessages, loadLocaleMessages } from './messages';
import { resolveDefaultUiLocale, getLocaleDirection } from '../../infrastructure/config/i18n';

const require = createRequire(import.meta.url);
const { resolvePreloadWebPreferences } = require('../../electron/preloadPath.cjs');
const { createPreloadApi } = require('../../electron/preload/api.cjs');

function Probe() {
  const { t, resolvedLocale } = useI18n();
  return <main lang={resolvedLocale} dir={getLocaleDirection(resolvedLocale)}>
    {t('serverBilling.days', { n: 1 })}|{t('serverBilling.days', { n: 30 })}
  </main>;
}

test('main window preferences, sandboxed preload, first dictionary load and UI agree', async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    for (const [os, saved, expected, direction] of [
      [['zh_HK.UTF-8'], null, 'zh-TW', 'ltr'],
      [['zh_Hans_HK'], null, 'zh-CN', 'ltr'],
      [['ja-JP', 'es-MX'], null, 'es', 'ltr'],
      [['ru-RU'], null, 'ru', 'ltr'],
      [['ar-EG'], null, 'ar', 'rtl'],
      [['fr-FR', 'ja-JP'], null, 'en', 'ltr'],
      [['zh-CN'], 'en', 'en', 'ltr'],
    ] as const) {
      const prefs = resolvePreloadWebPreferences('preload.bundle.cjs', os);
      assert.equal(prefs.sandbox, true);
      const netcatty = createPreloadApi({process: {argv: prefs.additionalArguments}});
      Object.defineProperty(globalThis, 'window', { configurable: true, value: { netcatty } });
      const locale = resolveDefaultUiLocale(saved);
      await loadLocaleMessages(locale);
      const output = renderToStaticMarkup(<I18nProvider locale={locale}><Probe /></I18nProvider>);
      assert.equal(locale, expected);
      assert.ok(output.includes('lang="' + expected + '" dir="' + direction + '"'), output);
      assert.equal(output.includes('serverBilling.days'), false);
      if (locale === 'en') assert.match(output, /1 day\|30 days/);
      if (locale === 'zh-CN' || locale === 'zh-TW') assert.match(output, /1 天\|30 天/);
    }
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('all six direct dictionaries describe immediate local deletion and protected recording deletion', async () => {
  const phrases = {
    en: [/immediately/, /permanently lost/, /Bookmarked/, /written/, /exported copies/, /Always allow/, /Choose a terminal/],
    'zh-CN': [/立即/, /永久丢失/, /已收藏/, /正在写入/, /已导出/, /始终允许/, /先选择终端/],
    'zh-TW': [/立即/, /永久遺失/, /已收藏/, /寫入中/, /匯出/, /一律允許/, /先選擇終端機/],
    ru: [/немедленно/, /навсегда/, /избранного/, /идёт запись/, /экспортированные/, /Всегда разрешать/, /выберите панель/],
    es: [/de inmediato/, /permanentemente/, /favoritas/, /en uso para grabar/, /exportadas/, /Permitir siempre/, /Elige un panel/],
    ar: [/فورًا/, /نهائيًا/, /المفضلة/, /الجاري تسجيلها/, /المصدّرة/, /السماح دائمًا/, /اختر لوحة/],
  } as const;
  for (const [locale, expected] of Object.entries(phrases)) {
    await loadLocaleMessages(locale);
    const dictionary = getLoadedLocaleMessages(locale);
    assert.ok(dictionary, locale);
    const local = dictionary['cloudSync.clearLocal.dialog.desc'];
    const recordings = dictionary['settings.remoteDesktopRecordings.clearAllConfirmDesc'];
    assert.match(local, expected[0]);
    assert.match(local, expected[1]);
    for (const phrase of expected.slice(2, 5)) assert.match(recordings, phrase);
    assert.match(recordings, /\{count\}/);
    assert.match(dictionary['settings.remoteDesktopRecordings.clearResult'], /\{count\}/);
    assert.ok(dictionary['settings.remoteDesktopRecordings.clearPreviewUnavailable']);
    assert.match(dictionary['plugins.hostActions.rememberEndpoint'], expected[5]);
    assert.match(dictionary['ai.chat.rebindUnavailable'], expected[6]);
    function RecordingProbe() {
      const { t } = useI18n();
      return <main>{t('settings.remoteDesktopRecordings.clearAllConfirmDesc', { count: 17 })}</main>;
    }
    const output = renderToStaticMarkup(<I18nProvider locale={locale}><RecordingProbe /></I18nProvider>);
    assert.match(output, /17/);
    assert.doesNotMatch(output, /\{count\}/);
  }
});
