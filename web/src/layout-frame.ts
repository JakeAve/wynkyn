// web/src/layout-frame.ts — the app's end of the layout frame: one hidden
// iframe, one request at a time. Protocol: ./layout-protocol.ts.
import type {
  FromFrame,
  LayRequest,
  LayResult,
  ToFrame,
} from "./layout-protocol.ts";

export const CANCELLED = Symbol("render cancelled");

type Port = Pick<MessagePort, "postMessage" | "onmessage">;
type Pending = {
  id: number;
  resolve: (r: LayResult) => void;
  reject: (e: unknown) => void;
  onPage?: () => void;
};

export class LayoutFrame {
  #port: Port | undefined;
  #pending: Pending | null = null;
  #nextId = 0;
  #sheets: LayResult["sheets"];

  constructor(port?: Port) {
    if (port) this.#attach(port);
  }

  #attach(port: Port): void {
    this.#port = port;
    port.onmessage = (e) => this.#onMessage(e.data as FromFrame);
  }

  #onMessage(m: FromFrame): void {
    // The frame sends sheets only when they change, and a superseded result
    // may be the one that carried them.
    if (m.type === "laid") this.#sheets = m.result.sheets ??= this.#sheets;
    const p = this.#pending;
    if (!p || (m.type === "laid" ? m.result.id : m.id) !== p.id) return;
    if (m.type === "page") p.onPage?.();
    else {
      this.#pending = null;
      if (m.type === "laid") p.resolve(m.result);
      else p.reject(new Error(m.message));
    }
  }

  #send(m: ToFrame): void {
    this.#port!.postMessage(m);
  }

  // Under /app/ on the hosted site the build prefixes this root path, as it
  // does web/index.html's "/web/app.js".
  #open(): void {
    const frame = document.createElement("iframe");
    frame.src = "/web/frame.html";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    // display:none would give the frame no layout, and Paged.js measures.
    frame.style.cssText =
      `position:absolute;left:-100000px;top:0;border:0;width:${document.documentElement.clientWidth}px;height:100vh`;
    const { port1, port2 } = new MessageChannel();
    this.#attach(port1);
    frame.addEventListener(
      "load",
      () => frame.contentWindow!.postMessage(null, location.origin, [port2]),
      { once: true },
    );
    frame.addEventListener("error", () => {
      const p = this.#pending;
      this.#pending = null;
      p?.reject(new Error("The layout frame failed to load"));
    }, { once: true });
    document.body.append(frame);
  }

  lay(r: Omit<LayRequest, "id">, onPage?: () => void): Promise<LayResult> {
    this.cancel();
    if (!this.#port) this.#open();
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#pending = { id, resolve, reject, onPage };
      this.#send({ type: "lay", request: { ...r, id } });
    });
  }

  cancel(): void {
    const p = this.#pending;
    if (!p) return;
    this.#pending = null;
    p.reject(CANCELLED);
    this.#send({ type: "cancel" });
  }
}
