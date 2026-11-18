// SPDX-License-Identifier: AGPL-3.0-only
// The tray window's first DOM test (host review of B, 4 and 7): an inference
// backend's form, with Tauri's `invoke` mocked. What a screen reader reads
// (each control named by its own label; the discovery list's checkboxes by
// their model; the filter; the live status), and the text area's value
// going out byte for byte.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { ConfigurationPanel, type ConfigurationView } from "./App";

/** Thirteen ids: past twelve, the list has a filter. */
const LISTED = Array.from({ length: 13 }, (_, i) => `model-${i}`);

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
    { name: "api_key", input_type: "secret", optional: true, default: null, description: "API key" },
    { name: "models", input_type: "str", optional: false, default: null, description: "one per line", multiline: true },
  ],
  instances: [
    {
      name: "work",
      owner: "inference/work",
      values: [
        { name: "kind", value: { select: "anthropic" }, set: true },
        { name: "api_key", value: null, set: true },
        { name: "models", value: { str: "typed-by-hand\n" }, set: true },
      ],
    },
  ],
};

/** Wait until the DOM settles after a click (a resolved `invoke`). */
const settle = () => new Promise((r) => setTimeout(r, 0));

let root: HTMLElement;
let dispose: () => void;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) => (cmd === "discover_models" ? LISTED : null));
  root = document.createElement("div");
  document.body.appendChild(root);
  dispose = render(() => <ConfigurationPanel cfg={inference} onChanged={() => {}} />, root);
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
      expect(box.labels?.[0]?.textContent?.trim()).toBe(LISTED[i]);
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
});
