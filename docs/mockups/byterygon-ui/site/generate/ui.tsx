// The components that are live in the mockup, with their examples: LIVE in generate.mjs.
import "./ui.css";
import { Component, cloneElement, isValidElement, useEffect, type ComponentType, type ReactElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

type Module = Record<string, ComponentType>;
const examples = import.meta.glob<Module>("@ui/components/{button,table,dialog}/*.example.tsx", { eager: true });
const sources = import.meta.glob<Module>(["@ui/components/{button,table,dialog}/*.tsx", "!@ui/components/*/*.{example,test}.tsx"], { eager: true });

const pick = (all: Record<string, Module>, name: string) => Object.entries(all).find(([path]) => path.split("/").at(-2) === name)?.[1];

/** The minimal example's root element, when that element is the component itself. */
function rootOf(Example: ComponentType, Component: unknown): ReactElement | null {
  const element = (Example as () => unknown)();
  return isValidElement(element) && element.type === Component ? (element as ReactElement) : null;
}
/** The minimal example with some props of the component changed: how a variant or a state is drawn. */
function With({ Example, Component, props }: { Example: ComponentType; Component: unknown; props: Record<string, unknown> }) {
  const element = rootOf(Example, Component);
  return element ? cloneElement(element, props) : <Example />;
}

/** An example that throws leaves the page alone and says so. */
class Guard extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    // Outside React's own turn: the caller writes into this root's element.
    setTimeout(this.props.onFail);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
function Ready({ onReady }: { onReady: () => void }) {
  useEffect(onReady, [onReady]);
  return null;
}

const roots = new Map<Element, Root>();
export function mount(el: Element, name: string, title: string, example: string, props?: Record<string, unknown>, onFail: () => void = () => {}, onReady: () => void = () => {}) {
  const Example = pick(examples, name)?.[example];
  if (!Example) return onFail();
  const root = createRoot(el);
  roots.set(el, root);
  root.render(
    <Guard onFail={() => (root.unmount(), roots.delete(el), onFail())}>
      {props ? <With Example={Example} Component={pick(sources, name)?.[title]} props={props} /> : <Example />}
      <Ready onReady={onReady} />
    </Guard>,
  );
}
/** Unmounts every example that has left the page. */
export function sweep() {
  for (const [el, root] of roots) if (!el.isConnected) (root.unmount(), roots.delete(el));
}
const known = new Map<string, boolean>();
/** Whether variants and states can be drawn from the minimal example by changing its props. */
export function canVary(name: string, title: string, example: string) {
  if (!known.has(name)) {
    const Example = pick(examples, name)?.[example];
    let ok = false;
    const Probe = () => {
      ok = Example ? rootOf(Example, pick(sources, name)?.[title]) !== null : false;
      return null;
    };
    const root = createRoot(document.createElement("div"));
    flushSync(() => root.render(<Probe />));
    root.unmount();
    known.set(name, ok);
  }
  return known.get(name);
}
