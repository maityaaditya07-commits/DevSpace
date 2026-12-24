import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createSink, editorAdapter, setViewOptions, viewOptions } from "../lib/code/cm";
import { cleanSettings, EDITOR_DEFAULTS } from "../lib/code/editor-settings";
import { conflicts, formatKeys, KeyMatcher, matches, parseKeys, recordEvent, reservedReason, resolveBindings } from "../lib/code/keybindings";

const ev = (key: string, code: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) =>
  ({ key, code, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift });

const LOOKS = { stickyScroll: true, bracketColors: true, indentGuides: true };

describe("keyboard shortcuts", () => {
  test("Cmd on macOS, Ctrl elsewhere; shown the way each platform writes them", () => {
    const [save] = parseKeys("mod+s")!;
    assert.equal(matches(ev("s", "KeyS", { meta: true }), save, true), true);
    assert.equal(matches(ev("s", "KeyS", { ctrl: true }), save, true), false, "Ctrl+S is not Cmd+S on a Mac");
    assert.equal(matches(ev("s", "KeyS", { ctrl: true }), save, false), true);
    assert.equal(formatKeys("mod+shift+p", true), "⇧⌘P");
    assert.equal(formatKeys("mod+shift+p", false), "Ctrl+Shift+P");
    assert.equal(formatKeys("mod+k z", true), "⌘K Z");
    assert.equal(formatKeys("ctrl+`", true), "⌃`");
    assert.equal(parseKeys("mod+banana+x"), null);
    assert.equal(parseKeys("shift"), null, "a modifier alone is not a shortcut");
  });

  test("letters follow the physical key (Option+Z on a Mac types Ω, but is still alt+z)", () => {
    const [wrap] = parseKeys("alt+z")!;
    assert.equal(matches(ev("Ω", "KeyZ", { alt: true }), wrap, true), true);
  });

  test("your shortcuts override the defaults; removing one leaves it empty; bad ones are ignored", () => {
    const b = resolveBindings({ save: "mod+alt+w", find: "", quickOpen: "not a key!!" }, true);
    assert.equal(b.save, "mod+alt+w");
    assert.equal(b.find, "");
    assert.equal(b.quickOpen, "mod+p", "an invalid override keeps the default");
    assert.equal(resolveBindings({}, false).replace, "ctrl+h");
    assert.equal(resolveBindings({}, true).replace, "mod+alt+f");
  });

  test("conflicts and keys the browser or macOS keep for themselves are reported", () => {
    const b = resolveBindings({ format: "mod+s" }, true);
    assert.deepEqual(conflicts(b, true).get("⌘S")?.sort(), ["format", "save"]);
    assert.match(reservedReason("mod+w", true)!, /macOS or the browser/);
    assert.match(reservedReason("mod+t", false)!, /browser/);
    assert.equal(reservedReason("mod+s", true), null);
  });

  test("chords: the first step waits, the second runs; too slow or wrong cancels", () => {
    let t = 0;
    const m = new KeyMatcher(resolveBindings({}, true), true, () => t);
    assert.equal(m.press(ev("k", "KeyK", { meta: true })), "pending");
    assert.equal(m.press(ev("z", "KeyZ")), "zen");
    assert.equal(m.press(ev("k", "KeyK", { meta: true })), "pending");
    t = 5000;
    assert.equal(m.press(ev("z", "KeyZ")), null, "too late");
    assert.equal(m.press(ev("k", "KeyK", { meta: true })), "pending");
    assert.equal(m.press(ev("x", "KeyX")), null, "not a chord");
    assert.equal(m.press(ev("p", "KeyP", { meta: true, shift: true })), "palette");
    assert.equal(m.press(ev("Meta", "MetaLeft", { meta: true })), null, "a lone modifier does nothing");
  });

  test("recording a shortcut from key presses", () => {
    assert.equal(recordEvent(ev("j", "KeyJ", { meta: true, shift: true }), true), "mod+shift+j");
    assert.equal(recordEvent(ev("j", "KeyJ", { ctrl: true }), false), "mod+j");
    assert.equal(recordEvent(ev("Shift", "ShiftLeft", { shift: true }), true), null);
  });
});

describe("editor settings", () => {
  test("stored values are checked and clamped; a font value can't break out of CSS", () => {
    assert.deepEqual(cleanSettings(null), EDITOR_DEFAULTS);
    const s = cleanSettings({ fontSize: 200, lineHeight: 0.2, tabSize: 3, wordWrap: "yes", fontFamily: 'x; } body { display:none', lineNumbers: false });
    assert.equal(s.fontSize, 32);
    assert.equal(s.lineHeight, 1);
    assert.equal(s.tabSize, "auto");
    assert.equal(s.wordWrap, false);
    assert.equal(s.fontFamily, EDITOR_DEFAULTS.fontFamily);
    assert.equal(s.lineNumbers, false);
    assert.equal(cleanSettings({ fontSize: 14.26 }).fontSize, 14.5);
  });

  test("new tabs get the current options; a change gives them new ones", () => {
    const adapter = editorAdapter(createSink());
    setViewOptions({ wordWrap: false, whitespace: false, lineNumbers: true, tabSize: "auto", ...LOOKS });
    const a = adapter.create("a.ts", "let x = 1;\n");
    const before = viewOptions.get(a);
    setViewOptions({ wordWrap: true, whitespace: false, lineNumbers: true, tabSize: 4, ...LOOKS });
    const b = adapter.create("b.ts", "let y = 2;\n");
    assert.notEqual(viewOptions.get(b), before, "the new tab carries the new options");
    assert.equal(b.tabSize, 4, "a fixed tab size wins over the detected one");
    assert.equal(a.tabSize, 2, "the old tab keeps its options until it is shown again");
    setViewOptions({ wordWrap: false, whitespace: false, lineNumbers: true, tabSize: "auto", ...LOOKS });
  });
});
