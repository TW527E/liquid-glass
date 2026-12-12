import componentsCss from "./components.css?raw";
import liquidGlassCss from "./liquid-glass.css?raw";

export { componentsCss, liquidGlassCss };

/** Combined library styles (liquid-glass + components). */
export const css = `${liquidGlassCss}\n${componentsCss}`;

export interface InjectStylesOptions {
  /** Include `components.css` (default true). */
  components?: boolean;
}

const injected = new WeakMap<Document | ShadowRoot, () => void>();

function styleText(options: InjectStylesOptions): string {
  return options.components === false ? liquidGlassCss : css;
}

function attachToRoot(root: Document | ShadowRoot, text: string): () => void {
  if (root instanceof Document) {
    const style = root.createElement("style");
    style.setAttribute("data-lg-styles", "");
    style.textContent = text;
    root.head.append(style);
    return () => style.remove();
  }

  if ("adoptedStyleSheets" in root && typeof CSSStyleSheet !== "undefined") {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    const prev = root.adoptedStyleSheets;
    root.adoptedStyleSheets = [...prev, sheet];
    return () => {
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
    };
  }

  const style = root.ownerDocument.createElement("style");
  style.setAttribute("data-lg-styles", "");
  style.textContent = text;
  root.append(style);
  return () => style.remove();
}

/**
 * Inject bundled CSS into a document or shadow root. Idempotent per `root`; returns a remover.
 */
export function injectStyles(root: Document | ShadowRoot, options: InjectStylesOptions = {}): () => void {
  const existing = injected.get(root);
  if (existing) return existing;

  const detach = attachToRoot(root, styleText(options));
  const remove = () => {
    if (!injected.has(root)) return;
    injected.delete(root);
    detach();
  };
  injected.set(root, remove);
  return remove;
}