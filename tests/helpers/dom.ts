// SPDX-License-Identifier: Apache-2.0
import { Window } from "happy-dom";
import { makeH } from "../../src/web/dom";
import type { H } from "../../src/web/dom";
import { makeS } from "../../src/web/svg";
import type { S } from "../../src/web/svg";

export interface Dom {
  win: Window; doc: Document; h: H; s: S; root: HTMLElement;
  q(selector: string): HTMLElement;
  all(selector: string): HTMLElement[];
  text(): string;
  click(target: string | Element): void;
  /** Sets a field's value and sends input and change, as a person's edit does. */
  fill(target: string | Element, text: string): void;
  key(target: string | Element, key: string): void;
  close(): Promise<void>;
}

/** A happy-dom window at a loopback address with the two builders and a root element in its body. */
export function dom(url = "http://127.0.0.1:4750/"): Dom {
  const win = new Window({ url });
  const doc = win.document as unknown as Document;
  const root = doc.createElement("div");
  doc.body.append(root);
  const q = (selector: string): HTMLElement => {
    const found = root.querySelector(selector);
    if (found === null) throw new Error(`nothing matches ${selector}`);
    return found as HTMLElement;
  };
  const el = (t: string | Element): HTMLElement => (typeof t === "string" ? q(t) : (t as HTMLElement));
  return {
    win, doc, h: makeH(doc), s: makeS(doc), root, q,
    all: (selector) => [...root.querySelectorAll(selector)] as HTMLElement[],
    text: () => root.textContent ?? "",
    click: (t) => { el(t).dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as unknown as Event); },
    fill(t, text) {
      const input = el(t) as HTMLInputElement;
      input.value = text;
      for (const type of ["input", "change"]) input.dispatchEvent(new win.Event(type, { bubbles: true }) as unknown as Event);
    },
    key: (t, key) => { el(t).dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event); },
    close: () => win.happyDOM.close(),
  };
}
