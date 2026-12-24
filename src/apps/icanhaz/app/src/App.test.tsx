// SPDX-License-Identifier: AGPL-3.0-only
// The tray window's first DOM test (host review of B, 4 and 7): an inference
// backend's form, with Tauri's `invoke` mocked. What a screen reader reads
// (each control named by its own label; the discovery list's checkboxes by
// their model; the filter; the live status), and the text area's value
// going out byte for byte.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createSignal } from "solid-js";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { ConfigurationPanel, RequestCard, type ConfigurationView, type Pending } from "./App";

/** Thirteen models: past twelve, the list has a filter. The last is
 * deprecated, as `claude-sonnet-4-5-20250929` is in Anthropic's real list
 * (U2). */
const LISTED: { id: string; note: string | null }[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ id: `model-${i}`, note: null })),
  { id: "model-old", note: "deprecated" },
];

const inference: ConfigurationView = {
  capability: "inference",
  instance_noun: "backend",
  owner_prefix: "inference/",
  single: false,
  description: null,
  icon: "🧠",
  writable: true,
  fields: [
    { name: "kind", input_type: { select: ["openai", "anthropic", "echo"] }, optional: false, default: null, description: null },
    { name: "base_url", input_type: "str", optional: false, default: null, description: null },
    { name: "api_key", input_type: "secret", optional: true, default: null, description: "API key" },
    { name: "models", input_type: "str", optional: false, default: null, description: "one per line", multiline: true },
    { name: "max_output", input_type: "number", optional: true, default: { number: 16384 }, description: "16,384 when unset" },
  ],
  instances: [
    {
      name: "work",
      owner: "inference/work",
      values: [
        { name: "kind", value: { select: "anthropic" }, set: true },
        { name: "base_url", value: { str: "https://api.anthropic.com" }, set: true },
        { name: "api_key", value: null, set: true },
        { name: "models", value: { str: "typed-by-hand\n" }, set: true },
        { name: "max_output", value: { number: 16384 }, set: true },
      ],
    },
  ],
};

/** Wait until the DOM settles after a click (a resolved `invoke`). */
const settle = () => new Promise((r) => setTimeout(r, 0));

let root: HTMLElement;
let dispose: () => void;
/** The configuration the panel shows; a test changes it as a save would. */
let setCfg: (cfg: ConfigurationView) => void;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) => (cmd === "discover_models" ? LISTED : null));
  root = document.createElement("div");
  document.body.appendChild(root);
  const [cfg, set] = createSignal(inference);
  setCfg = set;
  dispose = render(() => <ConfigurationPanel cfg={cfg()} onChanged={() => {}} />, root);
});

afterEach(() => {
  dispose();
  root.remove();
});

const button = (text: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text))!;

const openWork = async () => {
  button("edit").click();
  await settle();
};

describe("an inference backend's form", () => {
  it("names every control by its own label, the text area by `models` alone", async () => {
    await openWork();
    const area = root.querySelector("textarea")!;
    expect(area.labels).toHaveLength(1);
    expect(area.labels![0]!.textContent?.trim()).toBe("models");
    for (const control of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>("form select, form input")) {
      expect(control.labels?.length, control.id).toBe(1);
    }
  });

  it("lists discovered models as named checkboxes, with a named filter and a live status", async () => {
    await openWork();
    expect(root.querySelector("[aria-live]")).not.toBeNull();
    button("discover").click();
    await settle();
    expect(invoke).toHaveBeenCalledWith("discover_models", { instance: "work" });
    const boxes = [...root.querySelectorAll<HTMLInputElement>(".found-item input[type=checkbox]")];
    expect(boxes).toHaveLength(LISTED.length);
    for (const [i, box] of boxes.entries()) {
      const { id, note } = LISTED[i]!;
      expect(box.labels?.[0]?.textContent?.trim()).toBe(note ? `${id} ${note}` : id);
    }
    const filter = root.querySelector<HTMLInputElement>(".found input[type=text]")!;
    expect(filter.getAttribute("aria-label")).toBe("filter the listed models");
    // A click on a model's name ticks it (its label), not the text area.
    (boxes[1]!.labels![0] as HTMLLabelElement).click();
    expect(boxes[1]!.checked).toBe(true);
    [...root.querySelectorAll<HTMLButtonElement>(".found button")].find((b) => b.textContent?.startsWith("add"))!.click();
    await settle();
    expect(root.querySelector("textarea")!.value).toBe("typed-by-hand\nmodel-1\n");
  });

  it("sends the text area's value as typed, byte for byte", async () => {
    await openWork();
    const area = root.querySelector("textarea")!;
    const three = "one\ntwo\n\nthree\n";
    area.value = three;
    area.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    const saved = invoke.mock.calls.find(([cmd]) => cmd === "set_configuration");
    expect(saved).toBeDefined();
    const inputs = (saved![1] as { inputs: { name: string; value: unknown }[] }).inputs;
    expect(inputs.find((i) => i.name === "models")!.value).toEqual({ str: three });
  });
  /** The discover button and the words beside it (`.discover`). */
  const discoverButton = () => button("discover") as HTMLButtonElement;
  const besideIt = () => root.querySelector(".discover")!.textContent ?? "";
  const typeInto = (selector: string, value: string) => {
    const input = root.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  };

  it("U2: a deprecated model says so after its id, unticked and still tickable", async () => {
    await openWork();
    discoverButton().click();
    await settle();
    const old = [...root.querySelectorAll<HTMLLabelElement>(".found-item")].find((l) => l.textContent?.includes("model-old"))!;
    expect(old.textContent?.trim()).toBe("model-old deprecated");
    const box = old.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(false);
    old.click();
    expect(box.checked).toBe(true);
  });

  it("U2: an unsaved change discovery depends on disables the button, in words beside it", async () => {
    await openWork();
    expect(discoverButton().disabled).toBe(false);
    for (const [selector, value] of [
      ["#cfg-inference-base_url", "https://elsewhere.example"],
      ["#cfg-inference-kind", "openai"],
      ["#cfg-inference-api_key", "a-new-key"],
    ] as const) {
      await openWork();
      typeInto(selector, value);
      expect(discoverButton().disabled, selector).toBe(true);
      expect(besideIt(), selector).toContain("save first");
      // The words are text in the form, named to the button, not a tooltip.
      const words = root.querySelector<HTMLElement>(".discover .why-not")!;
      expect(discoverButton().getAttribute("aria-describedby")).toBe(words.id);
    }
    // A change to another field (the models themselves) changes nothing.
    await openWork();
    typeInto("textarea", "typed-by-hand\nanother\n");
    expect(discoverButton().disabled).toBe(false);
  });

  it("U2: saving the change enables the button again", async () => {
    await openWork();
    typeInto("#cfg-inference-base_url", "https://elsewhere.example");
    expect(discoverButton().disabled).toBe(true);
    root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(invoke.mock.calls.some(([cmd]) => cmd === "set_configuration")).toBe(true);
    // The daemon now holds the new URL: what a refresh after the save shows.
    const saved = structuredClone(inference);
    saved.instances[0]!.values.find((v) => v.name === "base_url")!.value = { str: "https://elsewhere.example" };
    setCfg(saved);
    await openWork();
    expect(discoverButton().disabled).toBe(false);
    expect(besideIt()).not.toContain("save first");
  });

  it("U2: a backend not saved yet says to save it first", async () => {
    button("add backend").click();
    await settle();
    expect(discoverButton().disabled).toBe(true);
    expect(besideIt()).toContain("save the backend first");
  });

  it("U2: the daemon's sentence is shown as it says it, not guessed", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "discover_models") throw "this backend has no API key";
      return null;
    });
    await openWork();
    discoverButton().click();
    await settle();
    expect(root.querySelector(".discover .form-err")!.textContent).toBe("this backend has no API key");
  });
  it("U2: another backend's form, or a new one, does not show the last list", async () => {
    await openWork();
    discoverButton().click();
    await settle();
    expect(root.querySelectorAll(".found-item").length).toBe(LISTED.length);
    button("add backend").click();
    await settle();
    expect(root.querySelector(".found")).toBeNull();
  });

  it("U4: a stored number shows in its field", async () => {
    const stored = structuredClone(inference);
    stored.instances[0]!.values.find((v) => v.name === "max_output")!.value = { number: 4096 };
    setCfg(stored);
    await openWork();
    expect(root.querySelector<HTMLInputElement>("#cfg-inference-max_output")!.value).toBe("4096");
  });

  it("U4: a number never stored shows the default the daemon applies", async () => {
    const older = structuredClone(inference);
    older.instances[0]!.values = older.instances[0]!.values.filter((v) => v.name !== "max_output");
    setCfg(older);
    await openWork();
    expect(root.querySelector<HTMLInputElement>("#cfg-inference-max_output")!.value).toBe("16384");
    button("add backend").click();
    await settle();
    expect(root.querySelector<HTMLInputElement>("#cfg-inference-max_output")!.value).toBe("16384");
  });
});

// The consent prompt's "remember" (mission 11, E fix 5): an approval is
// remembered for the key a page proved with its request, so the box is on
// offer only then. For any other request it is there, off, with the reason,
// and nothing is sent.
describe("the request card's remember box", () => {
  const request = (rememberable: boolean, over: Partial<Pending> = {}): Pending => ({
    id: "req-1",
    requester: "https://notes.example.com",
    summary: "terminal (your login shell)",
    reason: "open a shell",
    capability: { kind: "terminal", shell: null, jailed: false } as Pending["capability"],
    scope: { when: "true", allow: "true" },
    text: { when: [], allow: [] },
    offers: [],
    rememberable,
    fixed_lifetime: false,
    ...over,
  });
  let card: HTMLElement;
  let drop: () => void;
  const show = (rememberable: boolean, over: Partial<Pending> = {}) => {
    card = document.createElement("div");
    document.body.appendChild(card);
    drop = render(() => <RequestCard req={request(rememberable, over)} onResolved={() => {}} />, card);
  };
  afterEach(() => {
    drop();
    card.remove();
  });
  const box = () => card.querySelector<HTMLInputElement>("label.rem input[type=checkbox]")!;
  const approve = async () => {
    [...card.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve")!.click();
    await settle();
    return invoke.mock.calls.find(([cmd]) => cmd === "decide")![1] as { allow: boolean; remember: boolean };
  };

  it("is offered to a page that proved its key, and sent when ticked", async () => {
    show(true);
    expect(box().disabled).toBe(false);
    expect(card.textContent).not.toContain("not on offer");
    box().click();
    expect(await approve()).toMatchObject({ allow: true, remember: true });
  });

  it("is off, with the reason, for a request that proved none, and nothing is sent", async () => {
    show(false);
    expect(box().disabled).toBe(true);
    expect(box().checked).toBe(false);
    expect(card.textContent).toContain("not on offer: only a page that proves its pairing key is remembered");
    expect(card.textContent).toContain("only from a port of yours");
    box().click();
    expect(await approve()).toMatchObject({ allow: true, remember: false });
  });

  it("offers a lifetime only where one is used", () => {
    show(true);
    expect(card.querySelector(".controls select")).not.toBeNull();
    drop();
    card.remove();
    show(false, { fixed_lifetime: true });
    expect(card.querySelector(".controls select")).toBeNull();
    expect(card.textContent).toContain("when revoked");
  });

  it("calls a terminal what it is, whatever was asked", () => {
    show(true, { capability: { kind: "terminal", shell: null, jailed: true } });
    expect(card.textContent).toContain("terminal — your login shell");
    expect(card.textContent).toContain("there is none yet");
    expect(card.querySelector(".cap .toggle")).toBeNull();
  });

  it("cannot approve files with every right cleared", async () => {
    const rights = { read: true, write: false, create: false, delete: false, watch: false };
    show(true, { capability: { kind: "filesystem", roots: [{ path: "/notes", rights }] } });
    const button = [...card.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve")!;
    expect(button.disabled).toBe(false);
    card.querySelector<HTMLInputElement>(".rightset input:checked")!.click();
    await settle();
    expect(button.disabled).toBe(true);
  });
});
