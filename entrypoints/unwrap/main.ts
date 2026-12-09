/**
 * Link unwrapping: the page a tracking-redirector navigation is sent to by
 * the rules in `src/engine/privacy.ts`. The redirector URL arrives in the
 * fragment; the page replaces itself with the destination, so neither the
 * redirector nor this page stays in the tab's history.
 */
import '@/src/ui/app.css';
import { unwrapTarget } from '@/src/engine/unwrap';

const source = location.hash.slice(1);
// Only a top-level navigation is unwrapped; a page cannot use this one in a frame.
const target = window.top === window ? unwrapTarget(source) : null;
if (target) location.replace(target);
else {
  document.getElementById('source')!.textContent = source;
  document.getElementById('back')!.addEventListener('click', () => history.back());
  document.getElementById('app')!.hidden = false;
}
