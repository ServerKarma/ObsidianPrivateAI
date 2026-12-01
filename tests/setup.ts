import { requestUrlMock } from './mocks/obsidian';

Object.assign(globalThis, { __requestUrlMock: requestUrlMock });

// DOM helpers only exist in the jsdom environment (agent tests run in plain Node).
if (typeof HTMLElement !== 'undefined') {
  Object.defineProperty(HTMLElement.prototype, 'createEl', {
    value(this: HTMLElement, tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
      const el = document.createElement(tag);
      if (options?.cls) {
        el.className = options.cls;
      }
      if (options?.text) {
        el.textContent = options.text;
      }
      if (options?.attr) {
        for (const [k, v] of Object.entries(options.attr)) {
          el.setAttribute(k, v);
        }
      }
      this.appendChild(el);
      return el;
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'empty', {
    value(this: HTMLElement) {
      this.innerHTML = '';
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'addClass', {
    value(this: HTMLElement, cls: string) {
      this.classList.add(cls);
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'removeClass', {
    value(this: HTMLElement, cls: string) {
      this.classList.remove(cls);
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'setText', {
    value(this: HTMLElement, text: string) {
      this.textContent = text;
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'createDiv', {
    value(this: HTMLElement, options?: { cls?: string; text?: string }) {
      return (this as any).createEl('div', options);
    },
    configurable: true
  });


  Object.defineProperty(HTMLElement.prototype, 'createSpan', {
    value(this: HTMLElement, options?: { cls?: string; text?: string }) {
      return (this as any).createEl('span', options);
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'toggleClass', {
    value(this: HTMLElement, cls: string, on: boolean) {
      this.classList.toggle(cls, on);
    },
    configurable: true
  });

  Object.defineProperty(HTMLElement.prototype, 'setCssProps', {
    value(this: HTMLElement, props: Record<string, string>) {
      for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v);
    },
    configurable: true
  });

}
