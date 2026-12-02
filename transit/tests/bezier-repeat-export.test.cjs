const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { runInNewContext } = require("node:vm");

const html = readFileSync(join(__dirname, "../bezier-simulator.html"), "utf8");
const script = readFileSync(join(__dirname, "../bezier-simulator.js"), "utf8");
const noop = () => {};
const canvas = new Proxy({ createRadialGradient: () => ({ addColorStop: noop }) }, {
  get: (target, key) => target[key] ?? noop
});

class Control {
  constructor(attributes = {}) {
    this.attributes = { ...attributes };
    this.value = attributes.value ?? "";
    this.min = attributes.min ?? "";
    this.checked = Object.hasOwn(attributes, "checked");
    this.disabled = false;
    this.textContent = "";
    this.dataset = { shapeModel: attributes["data-shape-model"] };
    this.classList = { toggle: noop };
    this.listeners = new Map();
  }

  get valueAsNumber() {
    return this.value === "" ? NaN : Number(this.value);
  }

  addEventListener(event, handler) {
    this.listeners.set(event, handler);
  }

  fire(event) {
    this.listeners.get(event)?.({ target: this });
  }

  click() {
    if (!this.disabled) this.fire("click");
  }

  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  querySelector() { return new Control(); }
  getBoundingClientRect() { return { width: 640, height: 480 }; }
  getContext() { return canvas; }
  remove() {}
}

function openSimulator() {
  const controls = [...html.matchAll(/<[a-z][\w-]*\s+([^<>]+)>/gi)].map(([, tag]) =>
    new Control(Object.fromEntries([...tag.matchAll(/([\w-]+)(?:="([^"]*)")?/g)]
      .map(([, name, value]) => [name, value ?? ""])))
  );
  const root = {
    classList: { toggle: noop },
    querySelectorAll(selector) {
      const names = selector.split(",").map(item => item.trim().slice(1, -1));
      return controls.filter(control => names.some(name => control.hasAttribute(name)));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  };
  const get = name => root.querySelector("[data-bezier-" + name + "]");
  get("limb-law").value = "quadratic";
  get("cadence").value = "120";
  get("span").value = "20";
  get("gap").value = "continuous";

  let frame;
  const downloads = [];
  runInNewContext(script, {
    document: {
      querySelector: () => root,
      createElement: () => new Control(),
      body: { appendChild: noop }
    },
    window: { addEventListener: noop },
    requestAnimationFrame: callback => { frame = callback; },
    setTimeout: noop,
    URL: { createObjectURL: blob => { downloads.push(blob); return "blob:csv"; } },
    Blob
  });

  function update(name, value, event = "input") {
    if (typeof value === "boolean") get(name).checked = value;
    else get(name).value = String(value);
    get(name).fire(event);
    const callback = frame;
    frame = undefined;
    callback?.(0);
  }

  return { get, update, downloads };
}

async function modelSamples(download) {
  const lines = (await download.text()).trim().split("\n").filter(line => !line.startsWith("#"));
  assert.equal(lines.shift(), "time,flux,flux_err,model,epoch");
  return lines.map(line => Number(line.split(",")[3]));
}

test("a 0.05-day repeat cannot export a clipped transit", async () => {
  const { get, update, downloads } = openSimulator();
  const download = get("download");
  download.click();
  const single = await modelSamples(downloads.at(-1));
  assert.ok(single.some(flux => flux < 1) && single.includes(1), "the single transit has a dip and baseline");

  update("repeat", true, "change");
  update("period", 0.05);
  download.fire("click");
  const clipped = downloads.length > 1 ? await modelSamples(downloads.at(-1)) : [];
  assert.equal(downloads.length, 1, "short period produced a CSV, with " + clipped.filter(value => value === 1).length + " baseline samples");
  assert.equal(download.disabled, true);
  assert.match(get("repeat-warning").textContent, /too short.*full transit/i);
  assert.equal(get("period").getAttribute("aria-invalid"), "true");

  update("period", 1);
  assert.equal(download.disabled, false);
  assert.equal(get("repeat-warning").textContent, "");
  download.click();
  const repeat = await modelSamples(downloads.at(-1));
  assert.ok(repeat.some(flux => flux < 1) && repeat.includes(1), "a longer period restores dip and baseline");

  update("period", 0.05);
  update("repeat", false, "change");
  download.click();
  assert.deepEqual(await modelSamples(downloads.at(-1)), single, "single-transit export still works with the short repeat setting");
});

test("finite exposure increases the minimum repeat period", () => {
  const { get, update } = openSimulator();
  update("repeat", true, "change");
  update("cadence", 1800, "change");
  update("exposure", false, "change");
  update("period", 0.05);
  const suggestion = get("repeat-warning").textContent.match(/Use ([\d.]+) days/);
  assert.ok(suggestion, "the warning includes a usable period");

  update("period", Number(suggestion[1]));
  assert.equal(get("download").disabled, false);
  update("exposure", true, "change");
  assert.equal(get("download").disabled, true, "a period just covering the instantaneous transit clips a long exposure");
});
