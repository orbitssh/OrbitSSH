import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { Host } from "../../types";
import type { HostConnectionTestDialogProps } from "./HostConnectionTestDialog";

test("connection test discards its temporary auth fields on close or target change", async () => {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    pretendToBeVisual: true, url: "http://localhost",
  });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "NodeFilter", "MutationObserver", "DocumentFragment", "CustomEvent", "Event", "KeyboardEvent", "MouseEvent", "localStorage"]) {
    install(key, key === "window" ? dom.window : dom.window[key as keyof typeof dom.window]);
  }
  install("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  install("requestAnimationFrame", dom.window.requestAnimationFrame.bind(dom.window));
  install("cancelAnimationFrame", dom.window.cancelAnimationFrame.bind(dom.window));
  install("IS_REACT_ACT_ENVIRONMENT", true);
  const { default: React, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { I18nProvider } = await import("../../application/i18n/I18nProvider");
  const { HostConnectionTestDialog } = await import("./HostConnectionTestDialog");
  const root = createRoot(document.getElementById("root")!);
  const host: Host = {
    id: "test-host", label: "Test host", hostname: "one.example.invalid",
    port: 22, username: "first-user", tags: [], os: "linux", protocol: "ssh",
  };
  const fakeTest = {
    state: { status: "disconnected", error: null, needsAuth: true, progressValue: 0,
      chainProgress: null, progressLogs: [], hostKeyVerification: null, timeLeft: 0,
      isAwaitingUserInput: false, isCancelling: false, probeResult: null, probeCertHost: null, activeProtocol: "ssh" },
    cancelTest: () => {}, submitAuth: () => {}, retry: () => {},
  } as unknown as HostConnectionTestDialogProps["test"];
  let closes = 0;
  const render = async (open: boolean, currentHost: Host) => {
    await act(async () => {
      root.render(<I18nProvider locale="en"><HostConnectionTestDialog open={open} onClose={() => { closes++; }} host={currentHost} keys={[]} test={fakeTest} /></I18nProvider>);
    });
  };
  const input = (id: string) => document.getElementById(id) as HTMLInputElement;
  const enterPasswordAndReveal = async () => {
    const field = input("auth-password");
    const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(field, "synthetic-temp-password");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { field.parentElement!.querySelector("button")!.click(); });
    assert.equal(input("auth-password").type, "text");
    assert.equal(input("auth-password").value, "synthetic-temp-password");
  };
  try {
    await render(true, host);
    const dialog = document.querySelector('[role="dialog"][data-state="open"][data-host-connection-test-modal="true"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    const close = dialog.querySelector<HTMLButtonElement>('[data-dialog-close="true"]');
    assert.ok(close);
    await act(async () => { close.click(); });
    assert.equal(closes, 1, "native close shortcut target must close the dialog rather than the background session");
    await enterPasswordAndReveal();
    await render(false, host);
    assert.equal(input("auth-password"), null);
    await render(true, host);
    assert.equal(input("auth-password").value, "");
    assert.equal(input("auth-password").type, "password");
    await enterPasswordAndReveal();
    await render(true, { ...host, id: "new-test-host", hostname: "two.example.invalid", username: "second-user" });
    assert.equal(input("auth-password").value, "");
    assert.equal(input("auth-password").type, "password");
    assert.equal(input("auth-username").value, "second-user");
  } finally {
    await act(async () => { root.unmount(); });
    // Radix restores focus on the next timer turn using the DOM's CustomEvent.
    // Keep this window's constructors installed until it has dispatched the event.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
