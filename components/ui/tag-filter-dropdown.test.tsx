import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { I18nProvider } from '../../application/i18n/I18nProvider';
import { createDomRenderer, dispatchDomEvent, installDomEnvironment } from '../test-support/renderReactDom';
import { TagFilterDropdown } from './tag-filter-dropdown';

test('tag filter supports native selection and cancel never commits a draft rename', async () => {
    const dom = installDomEnvironment();
    const renderer = await createDomRenderer(dom.document);
    const old = new Map<string, PropertyDescriptor | undefined>();
    const install = (name: string, value: unknown) => {
        old.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    };
    class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
    install('Element', dom.window.Element);
    install('ResizeObserver', ResizeObserverStub);
    install('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0));
    install('cancelAnimationFrame', (id: number) => clearTimeout(id));
    dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
    dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
    const renames: string[][] = [];
    function Harness() {
        const [selected, setSelected] = React.useState<string[]>([]);
        return <I18nProvider locale="en"><TagFilterDropdown allTags={['prod', 'dev']} selectedTags={selected}
            onChange={setSelected} onEditTag={(name, next) => { renames.push([name, next]); }} /></I18nProvider>;
    }
    const click = (target: EventTarget) => dispatchDomEvent(target, new dom.window.MouseEvent('click', { bubbles: true }));
    const editText = (input: HTMLInputElement, value: string) => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        return dispatchDomEvent(input, new dom.window.Event('input', { bubbles: true }));
    };
    try {
        await renderer.render(<Harness />);
        await click(dom.document.querySelector('button[aria-label="Filter by tags"]')!);
        const search = dom.document.querySelector<HTMLInputElement>('input[aria-label="Search tags"]')!;
        assert.ok(search);
        await editText(search, ' prod  ');
        const selected = () => Array.from(dom.document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(x => x.textContent === 'prod')!;
        assert.ok(selected());
        assert.doesNotMatch(dom.document.body.textContent ?? '', /No matching tags/);
        await click(selected());
        assert.equal(selected().getAttribute('aria-pressed'), 'true');

        const rename = async (value: string) => {
            await click(dom.document.querySelector('button[aria-label="Rename tag: prod"]')!);
            const input = dom.document.querySelector<HTMLInputElement>('input[aria-label="Rename tag: prod"]')!;
            await editText(input, value);
            return input;
        };
        const input = await rename('discarded');
        const cancel = dom.document.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]')!;
        input.focus();
        await dispatchDomEvent(input, new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: cancel }));
        await click(cancel);
        assert.deepEqual(renames, []);
        assert.equal(selected().getAttribute('aria-pressed'), 'true');

        const confirmed = await rename('accepted');
        await dispatchDomEvent(confirmed, new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        assert.deepEqual(renames, [['prod', 'accepted']]);
    } finally {
        await renderer.unmount();
        dom.cleanup();
        for (const [name, descriptor] of old) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
});
