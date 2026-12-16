import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "../../application/i18n/I18nProvider.tsx";
import { SettingsFocusProvider } from "./SettingsFocusContext.tsx";
import { SettingsSearchControl } from "./SettingsSearchControl.tsx";
import { createDomRenderer, dispatchDomEvent, installDomEnvironment } from "../test-support/renderReactDom";

test("SettingsSearchControl collapsed state shows search open button", () => {
  const html = renderToStaticMarkup(
    <I18nProvider locale="en">
      <SettingsFocusProvider>
        <SettingsSearchControl />
      </SettingsFocusProvider>
    </I18nProvider>,
  );
  assert.match(html, /id="settings-search-open"/);
  assert.match(html, /Search settings/);
});

test("keyboard search scrolls to the active option without taking focus out of the input", async () => {
  const dom = installDomEnvironment();
  const renderer = await createDomRenderer(dom.document);
  const scrolled: string[] = [];
  Object.defineProperty(dom.window.HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: function (this: HTMLElement, options: ScrollIntoViewOptions) {
      assert.equal(options.block, "nearest");
      scrolled.push(this.id);
    },
  });
  try {
    await renderer.render(<I18nProvider locale="en"><SettingsFocusProvider><SettingsSearchControl /></SettingsFocusProvider></I18nProvider>);
    const toggle = dom.document.getElementById("settings-search-open")!;
    await dispatchDomEvent(toggle, new dom.window.MouseEvent("click", { bubbles: true }));
    const input = dom.document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const options = Array.from(dom.document.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    assert.ok(options.length > 2);
    assert.ok(options.every(option => option.tabIndex === -1));
    for (const [key, index] of [["ArrowDown", 1], ["ArrowDown", 2], ["ArrowUp", 1]] as const) {
      await dispatchDomEvent(input, new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      assert.equal(input.getAttribute("aria-activedescendant"), options[index].id);
      assert.equal(dom.document.activeElement, input);
    }
    assert.deepEqual(scrolled, [options[1].id, options[2].id, options[1].id]);
  } finally {
    await renderer.unmount();
    dom.cleanup();
  }
});
