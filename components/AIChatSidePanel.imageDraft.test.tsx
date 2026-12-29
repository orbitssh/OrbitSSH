import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type { AIDraft } from '../infrastructure/ai/types';
import type { OrbitAIRequest, OrbitAIResponse } from '../domain/orbitAI';
import { installFakeIndexedDb } from '../application/state/testSupport/fakeIndexedDb';
import {
  createDomRenderer, dispatchDomEvent, installDomEnvironment, runWithAct,
} from './test-support/renderReactDom';

const SCOPE = 'terminal:image-draft-test';
const IMAGE_NAME = 'remote-screen.png';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=';
const QUESTION = 'Read the screenshot';
const SCREENSHOT: AIDraft = {
  text: QUESTION,
  agentId: 'catty',
  attachments: [{
    id: 'remote-screen-fixture',
    filename: IMAGE_NAME,
    base64Data: PNG,
    dataUrl: 'data:image/png;base64,' + PNG,
    mediaType: 'image/png',
  }],
  selectedUserSkillSlugs: [],
  updatedAt: 1,
};

test('a delayed rejected screenshot restores only its own conversation draft', async (t) => {
  const dom = installDomEnvironment();
  const mockGlobal = (name: string, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    return () => {
      if (old) Object.defineProperty(globalThis, name, old);
      else Reflect.deleteProperty(globalThis, name);
    };
  };
  const restoreStorage = mockGlobal('localStorage', dom.window.localStorage);
  const restoreObserver = mockGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const restoreElement = mockGlobal('Element', dom.window.Element);
  const fakeIdb = installFakeIndexedDb();
  const restoreFrame = mockGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0));
  const restoreCancelFrame = mockGlobal('cancelAnimationFrame', clearTimeout);
  let failDecode = false;
  const restoreImage = mockGlobal('Image', class {
    src = '';
    naturalWidth = 1;
    naturalHeight = 1;
    async decode() { if (failDecode) throw new Error('synthetic decode failure'); }
  });
  // JSDOM has no image canvas. Only the encoding and account/IPC boundary are
  // mocked; the panel, composer, session navigation, and draft store are real.
  t.mock.method(dom.window.HTMLCanvasElement.prototype, 'getContext', () => ({
    drawImage() {},
  }));
  t.mock.method(dom.window.HTMLCanvasElement.prototype, 'toDataURL', () => SCREENSHOT.attachments[0].dataUrl);

  const requests: OrbitAIRequest[] = [];
  let rejectImage: ((response: OrbitAIResponse) => void) | undefined;
  const quota = {
    session: 'mock-cloud-session', available: true, remaining: 1000,
    screenshotAvailable: true, screenshotProfile: 'draft-regression', model: 'fixture-vision',
  };
  Object.defineProperty(dom.window, 'netcatty', {
    configurable: true,
    value: {
      orbitTeam: async () => ({ ok: false }),
      orbitAI: async (input: OrbitAIRequest): Promise<OrbitAIResponse> => {
        requests.push(input);
        if (input.kind === 'quota') return quota;
        if (input.kind === 'cancel') return { error: 'cancelled' };
        assert.equal(input.imagePng, PNG);
        return new Promise((resolve) => { rejectImage = resolve; });
      },
    },
  });

  const { getCloudSyncManager } = await import('../infrastructure/services/CloudSyncManager');
  const manager = getCloudSyncManager();
  const cloudState = manager.getState();
  t.mock.method(manager, 'getState', () => ({
    ...cloudState,
    providers: {
      ...cloudState.providers,
      webdav: {
        provider: 'webdav',
        status: 'connected',
        config: {
          endpoint: 'https://orbitssh.com/api/sync/desktop/v1/vault',
          authType: 'token',
          token: 'mock-token',
        },
      },
    },
  }));

  const { I18nProvider } = await import('../application/i18n/I18nProvider');
  const { TooltipProvider } = await import('./ui/tooltip');
  const { useAIState } = await import('../application/state/useAIState');
  const { useAISessionsStore } = await import('../application/state/aiSessionsStore');
  const { AIChatSidePanel } = await import('./AIChatSidePanel');
  let ai!: ReturnType<typeof useAIState>;
  let state!: ReturnType<typeof useAISessionsStore>;
  function Harness() {
    ai = useAIState();
    state = useAISessionsStore();
    return (
      <AIChatSidePanel
        {...ai}
        {...state}
        sessions={[...state.sessions]}
        scopeType="terminal"
        scopeTargetId="image-draft-test"
        isVisible
      />
    );
  }
  const renderer = await createDomRenderer(dom.document);
  const button = (selector: string) => {
    const element = renderer.container.querySelector<HTMLButtonElement>(selector);
    assert.ok(element, selector);
    assert.equal(element.disabled, false, selector);
    return element;
  };
  const click = (selector: string) => dispatchDomEvent(
    button(selector),
    new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }),
  );
  const pendingChats = () => requests.filter((request) => request.kind === 'chat');
  const settleRejection = async (error: 'imageUnsupported' | 'imagePrivacy') => {
    const complete = rejectImage;
    assert.ok(complete, 'the explicit send should reach the mocked cloud');
    rejectImage = undefined;
    await runWithAct(() => complete({ error }));
  };
  const seedScreenshot = () => runWithAct(() => {
    ai.updateDraft(SCOPE, 'catty', () => ({ ...SCREENSHOT }));
    ai.showDraftView(SCOPE);
  });
  const currentDraft = () => state.draftsByScope[SCOPE];
  const currentPanelMode = () => state.panelViewByScope[SCOPE]?.mode;
  const assertNoScreenshotInComposer = () => {
    assert.equal(renderer.container.querySelector<HTMLTextAreaElement>('textarea')?.value, '');
    assert.equal(currentDraft()?.text ?? '', '');
    assert.equal(currentDraft()?.attachments.length ?? 0, 0);
    assert.ok(!renderer.container.querySelector('button[aria-label*="remote-screen.png"]'));
  };

  try {
    await renderer.render(
      <I18nProvider locale="en"><TooltipProvider><Harness /></TooltipProvider></I18nProvider>,
    );
    await seedScreenshot();
    await click('[data-orbit-toggle]');
    assert.equal(pendingChats().length, 0, 'selecting cloud credits is not a paid send');
    assert.ok(renderer.container.querySelector('[data-orbit-composer]')?.textContent?.includes(quota.remaining.toLocaleString()));
    await click('button[aria-label="Send"]');
    assert.equal(pendingChats().length, 1);
    assert.equal(currentPanelMode(), 'session');
    const originalId = state.activeSessionIdMap[SCOPE];
    assert.ok(originalId);
    assertNoScreenshotInComposer();
    await settleRejection('imageUnsupported');
    assert.equal(currentDraft()?.text, QUESTION, 'the same conversation can retry');
    assert.deepEqual(currentDraft()?.attachments, SCREENSHOT.attachments);
    assert.equal(renderer.container.querySelector<HTMLTextAreaElement>('textarea')?.value, QUESTION);
    assert.equal(pendingChats().length, 1, 'restoring is not sending');

    await click('button[aria-label="Send"]');
    assert.equal(pendingChats().length, 2);
    await click('button[aria-label="New Chat"]');
    assert.equal(currentPanelMode(), 'draft');
    assertNoScreenshotInComposer();
    await settleRejection('imagePrivacy');
    assert.equal(currentPanelMode(), 'draft');
    assertNoScreenshotInComposer();
    assert.equal(pendingChats().length, 2, 'opening a new chat or rejecting the old one is not another send');
    assert.equal(state.sessions.find((session) => session.id === originalId)?.messages.at(-1)?.executionStatus, 'failed');

    // Re-entering the old session after New Chat still does not revive its
    // consumed draft; a sibling panel's selection may use the shared store.
    await seedScreenshot();
    await click('button[aria-label="Send"]');
    const returnId = state.activeSessionIdMap[SCOPE];
    assert.ok(returnId);
    await click('button[aria-label="New Chat"]');
    await runWithAct(() => {
      ai.showSessionView(SCOPE, returnId);
      ai.setActiveSessionId(SCOPE, returnId);
    });
    assert.equal(state.activeSessionIdMap[SCOPE], returnId);
    await settleRejection('imageUnsupported');
    assertNoScreenshotInComposer();
    assert.equal(pendingChats().length, 3);

    // Local image preparation can reject before a new session has rendered.
    // No IPC chat takes place, but the originating draft must remain retryable.
    await seedScreenshot();
    failDecode = true;
    await click('button[aria-label="Send"]');
    assert.equal(pendingChats().length, 3);
    assert.equal(currentDraft()?.text, QUESTION);
    assert.deepEqual(currentDraft()?.attachments, SCREENSHOT.attachments);
  } finally {
    await renderer.unmount();
    restoreImage();
    restoreCancelFrame();
    restoreFrame();
    fakeIdb.restore();
    restoreObserver();
    restoreElement();
    restoreStorage();
    dom.cleanup();
  }
});
