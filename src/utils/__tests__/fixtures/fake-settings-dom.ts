/**
 * Minimal DOM stand-in so tests can run the settings screen's REAL inline functions and the real
 * secret-field-lock script without a browser (the repo has no jsdom). It implements only what
 * those scripts touch: create/append/insert/remove, class + #id lookups, click dispatch.
 */
type Listener = () => unknown;

const classesOf = (el: FakeElement): string[] => el.className.split(/\s+/).filter(Boolean);

function matches(el: FakeElement, simple: string): boolean {
  if (simple.startsWith('.')) return classesOf(el).includes(simple.slice(1));
  if (simple.startsWith('#')) return el.id === simple.slice(1);
  if (/^[a-z][a-z0-9]*$/i.test(simple)) return el.tagName === simple.toUpperCase();
  return false; // attribute / pseudo selectors are not supported (callers treat that as "not found")
}

function descendants(root: FakeElement): FakeElement[] {
  return root.children.flatMap((child) => [child, ...descendants(child)]);
}

export class FakeElement {
  tagName: string;
  id = '';
  className = '';
  type = '';
  name = '';
  value = '';
  placeholder = '';
  autocomplete = '';
  readOnly = false;
  disabled = false;
  checked = false;
  onclick: Listener | null = null;
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  private text = '';
  private listeners: Record<string, Listener[]> = {};
  private attrs: Record<string, string> = {};

  constructor(tag: string, private readonly doc: FakeDocument) {
    this.tagName = tag.toUpperCase();
  }

  get textContent(): string { return this.text; }
  set textContent(value: string) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this.text = String(value);
  }

  get isConnected(): boolean {
    let node: FakeElement = this;
    while (node.parentNode) node = node.parentNode;
    return node === this.doc.body;
  }

  setAttribute(name: string, value: string): void { this.attrs[name] = String(value); }
  getAttribute(name: string): string | null { return name in this.attrs ? this.attrs[name] : null; }

  appendChild(node: FakeElement): FakeElement {
    node.remove();
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  append(...nodes: FakeElement[]): void { nodes.forEach((node) => this.appendChild(node)); }
  insertBefore(node: FakeElement, ref: FakeElement | null): FakeElement {
    node.remove();
    node.parentNode = this;
    const at = ref ? this.children.indexOf(ref) : -1;
    if (at < 0) this.children.push(node); else this.children.splice(at, 0, node);
    return node;
  }
  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    let scopes: FakeElement[] = [this];
    selector.trim().split(/\s+/).forEach((part) => {
      scopes = [...new Set(scopes.flatMap((scope) => descendants(scope).filter((el) => matches(el, part))))];
    });
    return scopes;
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] || null; }

  addEventListener(type: string, fn: Listener): void { (this.listeners[type] ||= []).push(fn); }
  click(): void {
    if (this.disabled) return;
    if (this.onclick) this.onclick();
    (this.listeners.click || []).forEach((fn) => fn());
  }
}

export class FakeDocument {
  readonly body: FakeElement;
  readyState = 'complete';
  constructor() { this.body = new FakeElement('body', this); }
  createElement(tag: string): FakeElement { return new FakeElement(tag, this); }
  getElementById(id: string): FakeElement | null {
    return descendants(this.body).find((el) => el.id === id) || null;
  }
  querySelector(selector: string): FakeElement | null { return this.body.querySelector(selector); }
  querySelectorAll(selector: string): FakeElement[] { return this.body.querySelectorAll(selector); }
  addEventListener(): void { /* DOMContentLoaded never fires: readyState is already complete */ }

  /** An input that sits alone inside its own div, like the labelled inputs in the settings HTML. */
  addInput(id: string, type: string, value = ''): FakeElement {
    const box = this.createElement('div');
    const input = this.createElement('input');
    input.id = id;
    input.type = type;
    input.value = value;
    box.appendChild(input);
    this.body.appendChild(box);
    return input;
  }
  addContainer(id: string): FakeElement {
    const box = this.createElement('div');
    box.id = id;
    this.body.appendChild(box);
    return box;
  }
}
