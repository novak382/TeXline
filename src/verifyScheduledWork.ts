// Only installed by --diagnostics on the private performance desktop.
// Observe new work without holding references to application callbacks or
// changing the identities of listeners registered with the browser.
export function observeScheduledWork() {
  const restore: (() => void)[] = [];
  const replace = <T extends object, K extends keyof T>(obj: T, key: K, fn: T[K]) => {
    const old = Object.getOwnPropertyDescriptor(obj, key);
    Object.defineProperty(obj, key, { configurable: true, writable: true, value: fn });
    restore.push(() => {
      if (old) Object.defineProperty(obj, key, old);
      else Reflect.deleteProperty(obj, key);
    });
  };
  const frames = new Set<number>(), idle = new Set<number>(), timers = new Set<number>(), intervals = new Set<number>();
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  replace(window, 'requestAnimationFrame', callback => {
    const id = raf(t => { frames.delete(id); callback.call(window, t); });
    frames.add(id);
    return id;
  });
  replace(window, 'cancelAnimationFrame', id => { frames.delete(id); caf(id); });
  if (typeof window.requestIdleCallback === 'function') {
    const request = window.requestIdleCallback.bind(window), cancel = window.cancelIdleCallback.bind(window);
    replace(window, 'requestIdleCallback', (callback, opts) => {
      const id = request(t => { idle.delete(id); callback.call(window, t); }, opts);
      idle.add(id);
      return id;
    });
    replace(window, 'cancelIdleCallback', id => { idle.delete(id); cancel(id); });
  }
  const timeout = window.setTimeout.bind(window), interval = window.setInterval.bind(window);
  replace(window, 'setTimeout', (callback: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (typeof callback !== 'function') return timeout(callback, ms, ...args);
    const id = timeout(() => { timers.delete(id); callback.apply(window, args); }, ms);
    timers.add(id);
    return id;
  });
  replace(window, 'setInterval', (callback: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = interval(callback, ms, ...args);
    intervals.add(id);
    return id;
  });
  for (const key of ['clearInterval', 'clearTimeout'] as const) {
    const clear = window[key].bind(window);
    replace(window, key, id => {
      if (id !== undefined) { timers.delete(id); intervals.delete(id); }
      clear(id);
    });
  }
  const listeners = new Map<string, number>();
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
    const seen = new WeakMap<EventListenerOrEventListenerObject, Set<string>>();
    const key = (type: string, options?: boolean | EventListenerOptions) =>
      (target === window ? 'window.' : 'document.') + type +
      ((typeof options === 'boolean' ? options : options?.capture) ? '.capture' : '');
    const subtract = (keys: Set<string> | undefined, name: string) => {
      if (!keys?.delete(name)) return;
      const n = (listeners.get(name) ?? 0) - 1;
      if (n) listeners.set(name, n);
      else listeners.delete(name);
    };
    replace(target, 'addEventListener', (type, fn, options) => {
      add(type, fn, options);
      // once listeners self-remove without calling the public remove method.
      if (!fn || (typeof options === 'object' && (options?.once || options?.signal?.aborted))) return;
      const names = seen.get(fn) ?? new Set<string>(), name = key(type, options);
      if (names.has(name)) return;
      seen.set(fn, names);
      names.add(name);
      listeners.set(name, (listeners.get(name) ?? 0) + 1);
      if (typeof options === 'object' && options?.signal) {
        options.signal.addEventListener('abort', () => subtract(names, name), { once: true });
      }
    });
    replace(target, 'removeEventListener', (type, fn, options) => {
      remove(type, fn, options);
      if (fn) subtract(seen.get(fn), key(type, options));
    });
  }
  return {
    snapshot: () => ({
      animationFrames: frames.size, idleCallbacks: idle.size, timeouts: timers.size,
      intervals: intervals.size, newDocumentWindowListeners: Object.fromEntries(listeners),
      documentAnimations: document.getAnimations().length,
    }),
    release: () => { for (const reset of restore.reverse()) reset(); },
  };
}
