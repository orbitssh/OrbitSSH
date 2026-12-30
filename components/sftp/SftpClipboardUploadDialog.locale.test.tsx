import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("clipboard upload confirmation uses the selected language and handles item counts", async () => {
  const dom = new JSDOM('<!doctype html><body><main id="root"></main></body>', {
    pretendToBeVisual: true,
    url: "http://localhost",
  });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  install("window", dom.window);
  for (const key of ["document", "navigator", "HTMLElement", "HTMLInputElement", "Node", "NodeFilter", "Element", "Event", "CustomEvent", "MutationObserver", "DocumentFragment"] as const) {
    install(key, dom.window[key]);
  }
  install("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  install("IS_REACT_ACT_ENVIRONMENT", true);
  let unmount: (() => Promise<void>) | undefined;
  try {
    const { default: React, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { I18nProvider } = await import("../../application/i18n/I18nProvider");
    const { loadLocaleMessages } = await import("../../application/i18n/messages");
    const { SftpClipboardUploadDialog } = await import("./SftpClipboardUploadDialog");
    const root = createRoot(document.getElementById("root")!);
    unmount = async () => { await act(async () => { root.unmount(); }); };
    for (const [locale, count, title, description, upload] of [
      ["en", 1, "Upload files from the clipboard?", "Upload this item to:", "Upload"],
      ["en", 6, "Upload files from the clipboard?", "Upload 6 items to:", "Upload"],
      ["zh-CN", 1, "要上传剪贴板中的文件吗？", "将此项目上传至：", "上传"],
      ["es", 2, "¿Subir los archivos del portapapeles?", "Elementos que se subirán: 2.", "Subir"],
    ] as const) {
      await act(async () => { await loadLocaleMessages(locale); });
      const files = Array.from({length: count}, (_, i) => ({
        name: "file-" + i, path: "/tmp/file-" + i, isDirectory: false,
      }));
      await act(async () => {
        root.render(<I18nProvider locale={locale}><SftpClipboardUploadDialog
          request={{scopeId: "fixture", side: "right", targetPath: "/srv/example", files, onConfirm: async () => {}}}
        /></I18nProvider>);
      });
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog);
      assert.equal(dialog.querySelector("h2")?.textContent, title);
      assert.ok(dialog.textContent?.includes(description));
      assert.ok(dialog.textContent?.includes("/srv/example"));
      assert.ok([...dialog.querySelectorAll("button")].some((button) => button.textContent === upload));
      if (count === 6) assert.ok(dialog.textContent?.includes("1 more"));
    }
  } finally {
    if (unmount) await unmount();
    dom.window.close();
    for (const [key, value] of previous) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
