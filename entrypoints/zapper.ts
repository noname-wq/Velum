/**
 * Element zapper: point at an element, pick how precise the selector is, hide.
 *
 * Injected into the top frame on demand from the popup. A transparent pane
 * over the page takes the pointer, so the page sees no clicks while picking;
 * the element under the pointer is found with `elementsFromPoint`. The UI
 * lives in a shadow root and uses Velum's design tokens. Hidden selectors are
 * stored by the background under the page's host (see `src/engine/zapper.ts`),
 * and each can be undone while the zapper is open or later under Sites.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { browser } from 'wxt/browser';
import tokens from '@/src/ui/tokens.css?raw';
import {
  defaultCandidate,
  rankCandidates,
  selectorCandidates,
  type Candidate,
  type ElementInfo,
} from '@/src/engine/zapper-core';
import type { ZapMessage } from '@/src/engine/zapper';
import type { ReportMessage } from '@/src/engine/report';
import { MAX_REPORT_SELECTORS } from '@/src/engine/report-core';

/** Most matched elements outlined at once. */
const MAX_BOXES = 150;

const STYLE = `
${tokens.replaceAll(":root[data-theme='dark']", ":host([data-theme='dark'])").replaceAll(':root', ':host')}
:host { all: initial; }
* { box-sizing: border-box; }
.glass { position: fixed; inset: 0; cursor: crosshair; pointer-events: auto; }
.box {
  position: fixed; pointer-events: none; border-radius: 3px;
  outline: 2px solid var(--v-brand); outline-offset: -1px;
  background: color-mix(in oklch, var(--v-brand) 16%, transparent);
}
.box.other { outline-style: dashed; background: color-mix(in oklch, var(--v-brand) 9%, transparent); }
.tag {
  position: fixed; pointer-events: none; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 2px 6px; border-radius: 5px; background: var(--v-brand); color: var(--v-on-brand);
  font: 500 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.panel {
  position: fixed; right: 16px; bottom: 16px; width: 320px; pointer-events: auto; cursor: default;
  display: flex; flex-direction: column; gap: 10px; padding: 12px;
  border-radius: 16px; background: var(--v-surface); color: var(--v-fg);
  box-shadow: var(--v-shadow), 0 0 0 1px var(--v-line);
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
}
header { display: flex; align-items: center; gap: 8px; cursor: grab; user-select: none; }
header.dragging { cursor: grabbing; }
.dot { width: 8px; height: 8px; border-radius: 99px; background: var(--v-brand); }
h1 { flex: 1; margin: 0; font-size: 13.5px; font-weight: 600; }
p { margin: 0; color: var(--v-muted); font-size: 12.5px; }
code {
  display: block; padding: 7px 9px; border-radius: 9px; background: var(--v-surface-2);
  box-shadow: inset 0 0 0 1px var(--v-line); color: var(--v-fg); word-break: break-all;
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; max-height: 76px; overflow: auto;
}
.scale { display: flex; justify-content: space-between; color: var(--v-subtle); font-size: 11px; margin-top: 2px; }
input[type=range] { width: 100%; margin: 0; accent-color: var(--v-brand); border-radius: 99px; }
input[type=range]:focus-visible { outline: none; box-shadow: var(--v-ring); }
.row { display: flex; gap: 6px; align-items: center; }
.row .grow { flex: 1; }
button {
  font: inherit; font-size: 12.5px; font-weight: 500; border: 0; border-radius: 9px; padding: 6px 10px; cursor: pointer;
  color: var(--v-fg); background: var(--v-surface-2); box-shadow: inset 0 0 0 1px var(--v-line);
}
button:hover:not(:disabled) { box-shadow: inset 0 0 0 1px var(--v-line-strong); }
button:focus-visible { outline: none; box-shadow: var(--v-ring); }
button:disabled { opacity: .5; cursor: default; }
button.primary { background: var(--v-brand); color: var(--v-on-brand); box-shadow: none; }
button.primary:hover:not(:disabled) { background: var(--v-brand-strong); }
button.icon { display: grid; place-items: center; padding: 4px; background: transparent; box-shadow: none; color: var(--v-muted); }
button.icon:hover { color: var(--v-fg); background: var(--v-surface-2); }
footer { display: flex; align-items: center; gap: 6px; padding-top: 8px; border-top: 1px solid var(--v-line); }
footer span { flex: 1; color: var(--v-muted); font-size: 12px; }
.error { color: var(--v-off); }
[hidden] { display: none !important; }
kbd { font: 11px ui-monospace, monospace; padding: 0 4px; border-radius: 4px; background: var(--v-surface-2); box-shadow: inset 0 0 0 1px var(--v-line); }
`;

const TEMPLATE = `
<div class="glass" part="glass"></div>
<div class="boxes"></div>
<section class="panel" role="dialog" aria-label="Velum: hide element">
  <header><span class="dot"></span><h1>Hide element</h1>
    <button type="button" class="icon" data-act="done" aria-label="Close" title="Close (Esc)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></header>
  <p class="hint">Point at something on the page and click it. <kbd>Esc</kbd> closes.</p>
  <div class="pick" hidden>
    <code class="selector"></code>
    <div style="margin-top:10px">
      <input type="range" class="precision" min="0" max="0" value="0" aria-label="Selector precision">
      <div class="scale"><span>Broad</span><span>Precise</span></div>
    </div>
    <p class="count" style="margin-top:6px"></p>
    <div class="row" style="margin-top:10px">
      <button type="button" data-act="wider" title="Select the enclosing element (↑)">Wider</button>
      <span class="grow"></span>
      <button type="button" data-act="back">Cancel</button>
      <button type="button" class="primary" data-act="hide">Hide</button>
    </div>
  </div>
  <p class="error" hidden></p>
  <footer><span class="hidden-count">Nothing hidden yet</span>
    <button type="button" data-act="report" hidden title="Ask the filter list's maintainers to hide this for everyone. You see the report before anything is sent.">Report</button>
    <button type="button" data-act="undo" disabled title="Undo (Ctrl+Z)">Undo</button>
    <button type="button" data-act="done">Done</button></footer>
</section>`;

function describe(el: Element): ElementInfo {
  const tag = el.localName;
  let nth = 1;
  let ofType = 0;
  for (const sib of el.parentElement?.children ?? [el]) {
    if (sib.localName !== tag) continue;
    ofType++;
    if (sib === el) nth = ofType;
  }
  return { tag, id: el.id || undefined, classes: [...el.classList], nth, ofType: Math.max(ofType, 1) };
}

function countMatches(selector: string, target: Element): number {
  try {
    return target.matches(selector) ? document.querySelectorAll(selector).length : 0;
  } catch {
    return 0;
  }
}

/** Short label for the hovered element: `tag#id.class`. */
function label(el: Element): string {
  const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
  return `${el.localName}${el.id ? `#${el.id}` : ''}${cls}`;
}

export default defineUnlistedScript(() => {
  const g = globalThis as { __velumZapper?: { stop(): void } };
  if (g.__velumZapper || window.top !== window) return;

  const host = document.createElement('velum-zapper');
  host.style.cssText =
    'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${STYLE}</style>${TEMPLATE}`;
  document.documentElement.append(host);

  const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
  const glass = $<HTMLDivElement>('.glass');
  const boxes = $<HTMLDivElement>('.boxes');
  const panel = $<HTMLElement>('.panel');
  const hint = $<HTMLParagraphElement>('.hint');
  const pick = $<HTMLDivElement>('.pick');
  const selectorOut = $<HTMLElement>('.selector');
  const precision = $<HTMLInputElement>('.precision');
  const countOut = $<HTMLParagraphElement>('.count');
  const errorOut = $<HTMLParagraphElement>('.error');
  const hiddenOut = $<HTMLSpanElement>('.hidden-count');
  const undoBtn = $<HTMLButtonElement>('[data-act="undo"]');
  const reportBtn = $<HTMLButtonElement>('[data-act="report"]');
  const hideBtn = $<HTMLButtonElement>('[data-act="hide"]');

  void browser.storage.local.get('settings').then((res) => {
    const theme = (res.settings as { theme?: string } | undefined)?.theme ?? 'system';
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    host.dataset.theme = dark ? 'dark' : 'light';
  });

  let hovered: Element | null = null;
  let target: Element | null = null;
  let ranked: Candidate[] = [];
  let busy = false;
  const history: string[] = [];

  const current = () => ranked[Number(precision.value)];

  // ── Drawing ──────────────────────────────────────────────────────────────
  function box(rect: DOMRect, other = false) {
    const b = document.createElement('div');
    b.className = other ? 'box other' : 'box';
    Object.assign(b.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    return b;
  }
  function draw() {
    const out: HTMLElement[] = [];
    if (target) {
      const sel = current()?.selector;
      const matched = sel ? [...document.querySelectorAll(sel)].slice(0, MAX_BOXES) : [target];
      for (const el of matched) if (el !== target) out.push(box(el.getBoundingClientRect(), true));
      out.push(box(target.getBoundingClientRect()));
    } else if (hovered) {
      const rect = hovered.getBoundingClientRect();
      out.push(box(rect));
      const tag = document.createElement('div');
      tag.className = 'tag';
      tag.textContent = label(hovered);
      Object.assign(tag.style, { left: `${Math.max(rect.left, 4)}px`, top: `${rect.top > 26 ? rect.top - 24 : rect.bottom + 4}px` });
      out.push(tag);
    }
    boxes.replaceChildren(...out);
  }
  let frame = 0;
  const redraw = () => {
    if (!frame) frame = requestAnimationFrame(() => ((frame = 0), draw()));
  };

  // ── State ────────────────────────────────────────────────────────────────
  function showError(text: string | null) {
    errorOut.hidden = !text;
    errorOut.textContent = text ?? '';
  }
  function updateFooter() {
    hiddenOut.textContent = history.length ? `${history.length} hidden on this page` : 'Nothing hidden yet';
    undoBtn.disabled = !history.length || busy;
    reportBtn.hidden = !history.length;
    reportBtn.disabled = busy;
  }
  function updateSelection() {
    const c = current();
    selectorOut.textContent = c?.selector ?? '';
    countOut.textContent = c ? (c.count === 1 ? 'Matches only this element' : `Matches ${c.count} elements`) : '';
    hideBtn.disabled = !c || busy;
    redraw();
  }
  function select(el: Element) {
    const chain: ElementInfo[] = [];
    for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) chain.push(describe(n));
    ranked = rankCandidates(selectorCandidates(chain).map((selector) => ({ selector, count: countMatches(selector, el) })));
    if (!ranked.length) {
      showError('No selector matches this element. Try “Wider” or another element.');
    } else showError(null);
    target = el;
    hovered = null;
    precision.max = String(Math.max(ranked.length - 1, 0));
    precision.value = String(Math.max(defaultCandidate(ranked), 0));
    precision.disabled = ranked.length < 2;
    hint.hidden = true;
    pick.hidden = false;
    updateSelection();
  }
  function toPicking() {
    target = null;
    ranked = [];
    pick.hidden = true;
    hint.hidden = false;
    redraw();
  }
  const pickable = (el: Element | null) => el && el !== document.documentElement && el !== document.body;

  function elementAt(x: number, y: number): Element | null {
    return document.elementsFromPoint(x, y).find((el) => el !== host && pickable(el)) ?? null;
  }

  // ── Actions ──────────────────────────────────────────────────────────────
  async function send(msg: ZapMessage): Promise<boolean> {
    busy = true;
    updateFooter();
    hideBtn.disabled = true;
    try {
      const res = (await browser.runtime.sendMessage(msg)) as { ok?: boolean; full?: boolean } | undefined;
      if (!res?.ok) showError(res?.full ? 'This site already has the most hiding rules Velum keeps.' : 'Velum could not save this rule.');
      return !!res?.ok;
    } catch {
      showError('Velum was updated or reloaded. Close this and try again.');
      return false;
    } finally {
      busy = false;
      updateFooter();
    }
  }
  async function hide() {
    const c = current();
    if (!c || busy) return;
    if (await send({ type: 'zap:add', selector: c.selector })) {
      history.push(c.selector);
      updateFooter();
      showError(null);
      toPicking();
    } else updateSelection();
  }
  async function undo() {
    const last = history.at(-1);
    if (!last || busy) return;
    if (await send({ type: 'zap:remove', selector: last })) {
      history.pop();
      updateFooter();
      redraw();
    }
  }
  /** Opens the report page for what was hidden here (in a new tab, through the background). */
  async function report() {
    if (!history.length || busy) return;
    const msg: ReportMessage = { type: 'report:open', selectors: history.slice(-MAX_REPORT_SELECTORS) };
    try {
      const res = (await browser.runtime.sendMessage(msg)) as { ok?: boolean } | undefined;
      if (!res?.ok) showError('Velum could not open the report page.');
    } catch {
      showError('Velum was updated or reloaded. Close this and try again.');
    }
  }
  function wider() {
    const parent = target?.parentElement ?? null;
    if (pickable(parent)) select(parent!);
  }
  function stop() {
    cancelAnimationFrame(frame);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', redraw, true);
    window.removeEventListener('resize', redraw);
    host.remove();
    delete g.__velumZapper;
  }

  // ── Events ───────────────────────────────────────────────────────────────
  glass.addEventListener('pointermove', (e) => {
    if (target) return;
    const el = elementAt(e.clientX, e.clientY);
    if (el !== hovered) {
      hovered = el;
      redraw();
    }
  });
  glass.addEventListener('pointerleave', () => {
    hovered = null;
    redraw();
  });
  glass.addEventListener('click', (e) => {
    e.stopPropagation();
    const el = elementAt(e.clientX, e.clientY);
    if (el) select(el);
  });
  // The pane covers the page: the document still scrolls under it, but inner
  // scroll containers would not, so wheel turns over them are passed on.
  glass.addEventListener(
    'wheel',
    (e) => {
      let n = elementAt(e.clientX, e.clientY);
      while (n && n !== document.body) {
        const { overflowY } = getComputedStyle(n);
        if (n.scrollHeight > n.clientHeight && (overflowY === 'auto' || overflowY === 'scroll')) break;
        n = n.parentElement;
      }
      if (!n || n === document.body) return;
      e.preventDefault();
      n.scrollBy({ left: e.deltaX, top: e.deltaY });
      redraw();
    },
    { passive: false },
  );

  panel.addEventListener('click', (e) => {
    const act = (e.target as Element).closest('button')?.dataset.act;
    if (act === 'hide') void hide();
    else if (act === 'undo') void undo();
    else if (act === 'report') void report();
    else if (act === 'wider') wider();
    else if (act === 'back') toPicking();
    else if (act === 'done') stop();
  });
  precision.addEventListener('input', updateSelection);

  // Drag the panel by its header, out of the way of what is being picked.
  const header = $<HTMLElement>('header');
  header.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button')) return;
    const rect = panel.getBoundingClientRect();
    const dx = e.clientX - rect.left;
    const dy = e.clientY - rect.top;
    header.setPointerCapture(e.pointerId);
    header.classList.add('dragging');
    const move = (ev: PointerEvent) => {
      const left = Math.min(Math.max(ev.clientX - dx, 0), innerWidth - rect.width);
      const top = Math.min(Math.max(ev.clientY - dy, 0), innerHeight - rect.height);
      Object.assign(panel.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto' });
    };
    const up = () => {
      header.classList.remove('dragging');
      header.removeEventListener('pointermove', move);
      header.removeEventListener('pointerup', up);
    };
    header.addEventListener('pointermove', move);
    header.addEventListener('pointerup', up);
  });

  function onKey(e: KeyboardEvent) {
    let handled = true;
    if (e.key === 'Escape') {
      if (target) toPicking();
      else stop();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') void undo();
    else if (target && e.key === 'ArrowUp') wider();
    else if (target && e.key === 'Enter' && !(e.target as Element | null)?.closest?.('velum-zapper')) void hide();
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', redraw, true);
  window.addEventListener('resize', redraw);

  g.__velumZapper = { stop };
});
