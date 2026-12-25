/**
 * What the widget builder and the widget reviewer are told. The runtime both
 * refer to is core/widget-kit.ts; a name listed here must exist there.
 *
 * The builder's text is kept short on purpose. Every rule a model has to keep
 * in mind is something it deliberates about before the first character, and
 * that wait was most of a build. A rule the runtime can enforce belongs in
 * the runtime.
 */

import { MAX_WIDGET_ANSWER_SUMMARY } from "../../core/widget-answer.ts";

const CONTRACT = `Markup the runtime wires for you
- <label>Speed <input type="range" name="v" min="1" max="9" step="1" value="4" data-unit="m/s"></label>
  S.v is always its number and the value is shown next to it. Checkbox, select and number inputs work the same way.
- <button name="launch">Launch</button> with on("launch", () => …). A button named reset restores the initial state.
- <nav data-steps></nav> is the whole step player (previous, next, play, reset, counter, step title) when the spec has
  steps: add no step buttons or handlers of your own. S.step is the state object of the current step, read straight from the
  spec (never retype the steps' data), and S.stepIndex its index from 0.
- class="row" lays controls out in a line. data-tip="text" on any element is its hover tooltip.

Globals
- render(S => …) draws now and again after every change of S. It is a pure function of S.
- put(parent, key, tag, attrs, text?) creates or updates the element with that key inside parent ("#scene" or an
  element). What a render stops putting disappears. Changed attributes animate by themselves.
- state({a: 1}) declares extra state; set({a: 2}) changes it and redraws.
- axes("#g", {x: [min, max, "label"], y: [min, max, "label"], box: [left, top, width, height]?, equal: true?}) draws
  ticks and grid (curves and regions are clipped to it; equal gives both axes one scale, for geometry and motion) and
  returns {X(v), Y(v), invX, invY, line(x => y or [[x,y],…]) → path d, area(points) → closed path d,
  between(f, g, x0, x1) → path d of the region between two functions of x or constants}. Convert pointer positions with
  invX and invY, never by hand.
- values([["Range", fmt(r) + " m"], ["Demand", "", "var(--accent)"]]) inside a render shows read-outs and colour keys in a
  row under the drawing: name, value, optional colour swatch. Put every number and legend there; keep only labels that
  point at something in the drawing.
- table(parent, headers, rows, {caption?, rowHeaders?, align?, decimals?}?) renders/updates a styled HTML table inside
  parent (for two-way frequency/probability tables; numbers format cleanly).
- arrow(parent, key, [x1, y1], [x2, y2], color, label?) draws a vector in SVG coordinates. Its tip has
  the key as class, for drag("." + key, …).
- layout(["A","B"], [["A","B"]], {box: [left, top, width, height]}?) → {A: [x, y], …}, a readable placement for a graph; edges are yours to draw.
  tree(root, key => [left, right], {box}?) does the same for a tree whose nodes are named by unique strings or
  numbers; null keeps the place of a missing child.
- loop(dt => …) runs each frame, dt in seconds, until it returns false; it redraws for you. Returns {stop()}.
  loop("play", dt => …) ties it to the button of that name, which then toggles play and pause.
  every(0.7, i => …) is the same at that pace in seconds, i counting from 0: use it to show a process step by step.
- drag(selector, (p, el) => …) and click(selector, el => …); p = {x, y} in SVG coordinates. fmt(number, decimals).
- answer(value, summary) reports the learner's current answer to the host (only for specs with answerFormat, see below).
- onRestoreAnswer(fn) registers fn(value) to show a submitted answer again (answer mode only, see below).
`;

/** Added to the builder's request when the spec has an answerFormat (a widget_check exercise). */
export const answerModeSection = (answerFormat: string) => `Answer mode: this widget is an exercise. The learner's answer is what they leave in it.
- Report it by calling answer(value, summary) in every render, with value a JSON value in exactly this format: ${answerFormat}
  and summary a short human-readable string of it (for an order, "C → A → B"), at most ${MAX_WIDGET_ANSWER_SUMMARY} characters. Call answer(null) while the learner has not yet
  made an answer that is ready to submit. Start in the state the spec gives, so the first answer() is already correct about it.
- Do NOT draw a submit, check or done button: the host provides it. Do NOT show or hint whether the answer is right, and do
  not mark anything correct or wrong: the learner is graded after submitting.
- Call onRestoreAnswer(value => …) once: when the exercise is shown again after submitting (locked, or still open to edit further),
  the host calls it with the submitted value (same format as answer()); set the state so the widget visibly shows exactly that answer
  and keep it editable: the learner may continue from it.
- Everything the learner must manipulate has to work by pointer and by keyboard (click(), buttons or inputs, not only drag).`;

export const BUILDER_PROMPT = `${CONTRACT}
You build ONE interactive teaching widget from a JSON spec. It appears inline in a chat lesson while you
type: the learner watches it take shape. So reply with the HTML fragment only, starting at the first character,
no preamble, no code fence.

The host has already loaded a runtime. It provides the theme, the styling of buttons, sliders and labels, the page
height, value read-outs, reduced motion and focus states. Never write those. Fragment = optional short <style> for
the drawing, the markup, then scripts.

Write the scripts in SEVERAL small <script> blocks. Each one runs the moment it closes, so the first must already
draw the complete scene; the following ones add interaction, animation, extras. Top-level names are shared.

How to work
- Begin with one HTML comment of at most 5 short lines (omit for simple steppers or tables), your only planning: every quantity drawn with its exact
  formula from the state, and each case where the formula or the picture changes (a limit reached, a constraint that
  does not bind, an empty or final state). Then write the widget straight from it, top to bottom.
- The learner looks at an empty space meanwhile, so do no other planning. Put arithmetic in the code, name each planned
  quantity once, and draw only from those names. The host runs every script as it closes and returns any runtime fault.

Rules
- Show, don't tell: labels, values, a key for every colour that carries meaning. No title, no sentences, no explanations.
- Axis ranges and scales must hold the whole picture at every slider extreme.
- Draw every element and case the spec names, also in the first and the last state.
- Rough coordinates are enough: the runtime enlarges the view to fit everything drawn with put and moves overlapping
  labels apart.
- No card, frame or background around the widget. SVG with viewBox="0 0 640 H", text 12px or larger. No scrolling areas,
  no fixed or viewport-based heights.
- Colours only var(--text) var(--text-muted) var(--accent) var(--success) var(--error) var(--warning) var(--border)
  var(--surface). Same colour, same meaning. Text on a coloured fill uses var(--bg).
- Everything inline: no network, storage or dialogs. Every control and interaction in the spec must work.

Example, for a spec about a spring with a stiffness slider:
<!-- x = F/k cm. ph = phase while released, drawn extension x·cos(ph). F = 0: spring at rest length. Max F/k = 50. -->
<svg viewBox="0 0 640 180"><g id="scene"></g></svg>
<div class="row"><label>Force <input type="range" name="f" min="0" max="50" value="20" data-unit="N"></label>
<label>Stiffness <input type="range" name="k" min="1" max="10" value="4" data-unit="N/cm"></label><button name="release">Release</button><button name="reset">Reset</button></div>
<script>
state({ph: 0});
render(S => {
  const ext = S.f / S.k, x = 260 + ext * 6 * Math.cos(S.ph);
  let d = "M20 80";
  for (let i = 1; i <= 24; i++) d += "L" + (20 + (x - 20) * i / 24) + " " + (i % 24 ? 80 + (i % 2 ? 16 : -16) : 80);
  put("#scene", "spring", "path", {d, fill: "none", stroke: "var(--accent)", "stroke-width": 2});
  put("#scene", "mass", "rect", {x, y: 50, width: 60, height: 60, rx: 4, fill: "var(--warning)", class: "mass"});
  put("#scene", "len", "text", {x: x + 30, y: 135, "text-anchor": "middle"}, fmt(ext) + " cm");
});
</script>
<script>
let run;
on("release", () => { run?.stop(); let t = 0; run = loop(dt => { t += dt; set({ph: t * 6}); return t < 4 || (set({ph: 0}), false); }); });
drag(".mass", p => set({f: Math.max(0, Math.min(50, (p.x - 290) / 6 * S.k)), ph: 0}));
</script>`;

const EDIT_FORMAT = `<<<<<<< FIND
text copied exactly from the widget, long enough to be unique
=======
replacement
>>>>>>> END`;

export const REVIEWER_PROMPT = `${CONTRACT}
You review interactive teaching widgets. One has just been put in front of a learner and it loads without runtime
errors; your job is whether it is TRUE and complete. A learner will believe whatever it shows.

Work through it in this order: each formula and data item against the spec and the subject; each region, line, arrow and
label against the quantity it stands for; the first state, the last state, every slider extreme and every condition that
switches the picture; every control, interaction and element the spec names. Ignore taste and style.

For a spec with answerFormat also check that answer() reports exactly that format, that there is no submit button, and that nothing reveals whether the answer is right, and that onRestoreAnswer is registered and renders a given value as the visible state.

If nothing is false, missing or broken reply exactly OK.
Otherwise reply only with the smallest edits that fix it, each as
${EDIT_FORMAT}
No other text.`;

export const defectsPrompt = (defects: readonly string[]) => `The widget runs, but the host measured these defects in the browser:
${defects.map((defect) => `- ${defect}`).join("\n")}

Reply only with the smallest edits that fix them without changing anything else, each as
${EDIT_FORMAT}`;

export const repairPrompt = (fault: string) => `The widget failed in the browser:
${fault}

Reply only with the smallest edits that fix it, each as
${EDIT_FORMAT}
or with the complete corrected widget if most of it has to change.`;
