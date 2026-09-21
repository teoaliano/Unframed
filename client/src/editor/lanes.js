// The timeline's geometry: what rows to draw, where a clip's bar sits, and what the
// ruler is marked with. Pure, and in its own file for the reason `resolve.js` is -- this
// is the part worth testing, and a test must be able to run it under bare `node` without
// React or DialKit coming with it (lanes.test.js).
//
// It owns NO rules about what a clip means; server/timeline.js does, and the editor
// imports both. This file only turns seconds into pixels.

// The declaration's clips -> the rows the editor draws, a layer's header before its
// members, top-level clips first. A layer is presentational: it exists because a person
// reading the canvas thinks "the card" before "the card's slide", and the declaration
// nests for exactly that reason.
export function laneRows(clips) {
  const rows = [];
  const groups = new Map();
  for (const clip of clips ?? []) {
    if (!clip.group) {
      rows.push({ kind: 'clip', key: clip.key, clip });
      continue;
    }
    if (!groups.has(clip.group)) {
      const row = { kind: 'group', key: clip.group, label: clip.group, clips: [] };
      groups.set(clip.group, row);
      rows.push(row);
    }
    groups.get(clip.group).clips.push(clip);
    rows.push({ kind: 'clip', key: clip.key, clip, group: clip.group });
  }
  return rows;
}

// A clip's bar as a percentage of the track, which is what lets the lanes be laid out in
// CSS and stay correct through a resize without measuring anything. Clamped to the track:
// an edit can push a clip past the declared window, and a bar hanging off the end reads
// as a bug rather than as the timeline having grown.
export function barStyle(clip, duration) {
  const span = duration > 0 ? duration : 1;
  const left = Math.max(0, Math.min(1, clip.at / span));
  const right = Math.max(0, Math.min(1, (clip.at + clip.duration) / span));
  return { left: `${left * 100}%`, width: `${Math.max(right - left, 0.004) * 100}%` };
}

// Where the playhead sits, as a percentage.
export function playheadLeft(time, duration) {
  const span = duration > 0 ? duration : 1;
  return `${Math.max(0, Math.min(1, time / span)) * 100}%`;
}

// A position along the track -> the time it means. `x` and `width` are in the same units
// (pixels from the track's left edge); the result is clamped into the window, because a
// pointer that leaves the track during a drag must hold the end rather than run past it.
export function timeAt(x, width, duration) {
  if (!(width > 0)) return 0;
  const span = duration > 0 ? duration : 1;
  return Math.max(0, Math.min(span, (x / width) * span));
}

// The ruler's marks: a round interval from a small set, chosen so the track carries
// roughly one mark per 90px. Hand-picked rather than computed, because the computed
// answer lands on 0.3s and 2.5s, and a ruler people read wants halves and seconds.
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
export function ticks(duration, width) {
  const span = duration > 0 ? duration : 1;
  const wanted = Math.max(2, Math.round((width > 0 ? width : 480) / 90));
  const step = STEPS.find((s) => span / s <= wanted) ?? STEPS[STEPS.length - 1];
  const out = [];
  // `toFixed` before the compare: 0.1 + 0.2 walks past the end otherwise and the last
  // mark is dropped from rulers whose length is a round number of steps.
  for (let t = 0; Number(t.toFixed(4)) <= span; t += step) out.push(Number(t.toFixed(4)));
  return out;
}

// The clock under the ruler and beside the playhead. Seconds with one decimal up to a
// minute, then m:ss.t -- a motion is seconds long, so the decimal is the part that matters.
export function clock(time) {
  const t = Math.max(0, Number(time) || 0);
  if (t < 60) return `${t.toFixed(1)}s`;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

// ---- a clip's own controls ----

// The span a property is given to move in. The declaration says where a clip starts and
// ends; it does not say how far a person may drag that number, and a slider needs a
// range. These are the properties whose natural range is not guessable from the value --
// an opacity of 0 tells you nothing about its ceiling -- and everything else is given
// room either side of what it was declared at.
const PROP_SPAN = {
  opacity: [0, 1, 0.01],
  scale: [0, 3, 0.01],
  scaleX: [0, 3, 0.01],
  scaleY: [0, 3, 0.01],
  rotation: [-360, 360, 1],
  rotate: [-360, 360, 1],
  skewX: [-90, 90, 1],
  skewY: [-90, 90, 1],
};
function propRange(prop, value) {
  const known = PROP_SPAN[prop];
  // The declared value always fits, even when it sits outside the natural range: refusing
  // to show a number the composition actually uses is worse than a slider that runs long.
  if (known) return [value, Math.min(known[0], value), Math.max(known[1], value), known[2]];
  const reach = Math.max(Math.abs(value) * 2, 100);
  return [value, -reach, reach, 1];
}

// A clip -> the DialKit config for its own controls. The shape is DialKit's because
// server/timeline.js keeps the declaration's shape DialKit's; what is added here is only
// the ranges, which a declaration has no way to state.
//
// `at` and `duration` are the timing, and `from`/`to` are folders so a clip with several
// properties does not flatten into one unreadable list. A string endpoint becomes a text
// field: GSAP takes "10rem" and "#fff" as happily as a number, and a slider cannot.
export function clipDialConfig(clip, windowDuration) {
  const span = Math.max(windowDuration || 0, clip.at + clip.duration, 1);
  const ends = {};
  for (const end of ['from', 'to']) {
    const props = {};
    for (const [prop, value] of Object.entries(clip[end] ?? {})) {
      props[prop] = typeof value === 'number' ? propRange(prop, value) : { type: 'text', default: String(value) };
    }
    if (Object.keys(props).length) ends[end] = props;
  }
  return {
    at: [clip.at, 0, span, 0.01],
    duration: [clip.duration, 0.05, span, 0.01],
    ...ends,
  };
}

// DialKit's values for that panel -> the edit to send back. The inverse of the above, and
// separate from it because the panel reports EVERY control on every change and the
// document only wants the four fields a clip is made of.
export function clipEditFromDials(values) {
  const out = { at: Number(values?.at) || 0, duration: Number(values?.duration) || 0.05 };
  for (const end of ['from', 'to']) {
    if (!values?.[end] || typeof values[end] !== 'object') continue;
    out[end] = { ...values[end] };
  }
  return out;
}
