import { RegistryContext } from "@effect/atom-react";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createElement } from "react";

const registry = AtomRegistry.make();
const subscribeNow = registry.subscribe.bind(registry);

/** What the server changes by itself: a thread, and the rows of all threads. */
const SERVER_STATE = /^environment-(thread|shell)-state/;
function comesFromServer<A>(atom: Atom.Atom<A>): boolean {
  const sources = new Set<AtomRegistry.Node<unknown>>([registry.ensureNode(atom)]);
  // The loop also visits what it adds.
  for (const source of sources) {
    if (SERVER_STATE.test(source.atom.label?.[0] ?? "")) return true;
    for (const parent of source.parents) sources.add(parent);
  }
  return false;
}

let holds = 0;
const waiting = new Map<object, () => void>();

/** Hears about server data late while it is held. The values themselves are never late. */
export const appAtomRegistry: AtomRegistry.AtomRegistry = Object.assign(registry, {
  subscribe: <A>(
    atom: Atom.Atom<A>,
    listener: (value: A) => void,
    options?: { readonly immediate?: boolean },
  ) => {
    const subscription = {};
    let subscribed = false;
    const unsubscribe = subscribeNow(
      atom,
      (value) => {
        if (holds > 0 && subscribed && comesFromServer(atom)) {
          waiting.set(subscription, () => listener(value));
        } else {
          listener(value);
        }
      },
      options,
    );
    subscribed = true;
    return () => {
      waiting.delete(subscription);
      unsubscribe();
    };
  },
});

/**
 * Keeps server data from rendering the app during a short motion, which would stand still for
 * each render. All of it arrives as one update on release, or after `longestMs`.
 */
export function holdServerData(longestMs: number): () => void {
  let held = true;
  holds += 1;
  const release = () => {
    if (!held) return;
    held = false;
    clearTimeout(timer);
    holds -= 1;
    if (holds > 0) return;
    for (const [subscription, deliver] of waiting) {
      waiting.delete(subscription);
      deliver();
    }
  };
  // A hidden window draws no frames, so its motion never ends.
  const timer = setTimeout(release, longestMs);
  return release;
}

export function AppAtomRegistryProvider({ children }: React.PropsWithChildren) {
  return createElement(RegistryContext.Provider, { value: appAtomRegistry }, children);
}

/**
 * Calls `listener` with each value after the current one. A bare `subscribe` never computes a
 * derived atom nobody has read, so it never learns its parents and never fires.
 */
export function subscribeAtomChanges<A>(
  atom: Atom.Atom<A>,
  listener: (value: A) => void,
): () => void {
  let current = true;
  return appAtomRegistry.subscribe(
    atom,
    (value) => {
      if (current) {
        current = false;
        return;
      }
      listener(value);
    },
    { immediate: true },
  );
}
