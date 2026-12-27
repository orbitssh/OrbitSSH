"use strict";

// Run after npm run build so geometry is measured with the packaged Tailwind CSS.
if (!process.versions.electron) {
  require("node:test")("team unlock form layout", { skip: "npm run test:team-unlock-layout" }, () => {});
} else {
  const { app, BrowserWindow } = require("electron");
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-team-layout-"));
  app.setPath("userData", temp);
  app.whenReady().then(async () => {
    const styles = fs.readdirSync("dist/assets").filter(name => /^index-.*\.css$/.test(name));
    assert.equal(styles.length, 1, "Build the desktop frontend first");
    fs.copyFileSync(path.join("dist/assets", styles[0]), path.join(temp, "app.css"));
    require("esbuild").buildSync({
      bundle: true, jsx: "automatic", outfile: path.join(temp, "fixture.js"),
      define: { "process.env.NODE_ENV": '"production"' },
      stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
        import { createRoot } from 'react-dom/client';
        import { OrbitTeamsPanel } from './components/cloud-sync/OrbitTeamsPanel';
        import { I18nProvider } from './application/i18n/I18nProvider';
        import { loadLocaleMessages, LOCALE_MESSAGE_KEYS } from './application/i18n/messages';
        import { getUiThemeById } from './infrastructure/config/uiThemes';
        import { buildAppThemeCssVars } from './application/state/settingsStateDefaults';
        document.documentElement.style.setProperty('--radius', '0.65rem');
        const theme = getUiThemeById("light", "purplepeter");
        const vars = buildAppThemeCssVars(theme.tokens, 'theme', '');
        for (const [name, value] of Object.entries(vars)) document.documentElement.style.setProperty(name, value);
        window.netcatty = { orbitTeam: async () => ({ unlocked: false, teams: [], invites: [] }) };
        const root = createRoot(document.querySelector('main'));
        window.locales = LOCALE_MESSAGE_KEYS;
        window.measure = async (locale, width) => {
          document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
          document.querySelector('main').style.width = width + 'px';
          await loadLocaleMessages(locale);
          root.render(<I18nProvider locale={locale}><OrbitTeamsPanel token="fixture" canCreate /></I18nProvider>);
          for (let i = 0; i < 100; i++) {
            await new Promise(r => requestAnimationFrame(r));
            if (i > 0 && document.querySelector('form input')) break;
          }
          const form = document.querySelector('form');
          const rect = selector => form.querySelector(selector).getBoundingClientRect().toJSON();
          return { input: rect('input'), button: rect('button'), help: rect('p'),
            overflow: form.scrollWidth - form.clientWidth };
        };
      ` },
    });
    fs.writeFileSync(path.join(temp, "index.html"),
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="app.css"><main></main><script src="fixture.js"></script>');
    const win = new BrowserWindow({ width: 850, height: 500, show: false,
      webPreferences: { backgroundThrottling: false, sandbox: true } });
    await win.loadFile(path.join(temp, "index.html"));
    const run = code => win.webContents.executeJavaScript(code);
    for (const locale of await run("window.locales")) {
      for (const width of [708, 520, 480, 300, 260]) {
        const { input, button, help, overflow } = await run(`window.measure(${JSON.stringify(locale)}, ${width})`);
        const label = `${locale} / ${width}px`;
        assert.equal(overflow, 0, label);
        assert.ok(help.top >= input.bottom, label);
        if (width >= 520) {
          assert.equal(button.top, input.top, label);
          assert.equal(button.bottom, input.bottom, label);
          assert.ok(button.left >= input.right || button.right <= input.left, label);
        } else {
          assert.ok(button.top >= help.bottom, label);
          assert.equal(button.width, input.width, label);
        }
        if (process.env.ORBIT_LAYOUT_SCREENSHOTS && locale === "zh-CN" && (width === 708 || width === 300)) {
          const height = await run("document.querySelector('main').offsetHeight");
          const image = await win.webContents.capturePage({ x: 0, y: 0, width, height });
          fs.writeFileSync(path.join(process.env.ORBIT_LAYOUT_SCREENSHOTS, `team-${width}.png`), image.toPNG());
        }
        console.log("PASS", label);
      }
    }
    win.destroy();
  }).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
  app.on("quit", () => {
    try { fs.rmSync(temp, { recursive: true, force: true }); }
    catch (error) { console.warn("Test profile cleanup:", error.message); }
  });
}
