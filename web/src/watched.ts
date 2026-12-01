import { SignalWatcher } from "@lit-labs/signals";
import type { PropertyValues, ReactiveElement } from "lit";

type Constructor<T = object> = new (...args: any[]) => T;

/**
 * SignalWatcher that stays quiet once the element is removed. Lit still runs
 * an update that was pending when the element left the page, and
 * SignalWatcher then watches the element's signals again – for good, since it
 * only stops watching on disconnect. Such a detached element re-rendered on
 * every change; the old project view did, and fought the new one over the
 * folder list until the browser hung. Detached elements skip their updates;
 * connecting again requests a fresh one.
 */
export function Watched<T extends Constructor<ReactiveElement>>(Base: T) {
  class Watched extends SignalWatcher(Base) {
    protected shouldUpdate(changed: PropertyValues): boolean {
      return this.isConnected && super.shouldUpdate(changed);
    }
  }
  return Watched;
}
