// The clip declaration: what a motion says about WHEN each of its animations happens, so
// the editor can draw a lane for it and the composition can build its GSAP timeline from
// the same numbers. The contract, from the agent's side, is one call beside `unframed.dials`:
//
//   unframed.timeline("Scene", {
//     duration: 3,
//     card: { slide: { at: 0, duration: 1.2, from: { x: -400, opacity: 0 },
//                      to: { x: 0, opacity: 1 }, ease: "power3.out" } },
//   }, function (v) {
//     var c = v.card.slide, at = tl.time();
//     tl.clear();
//     tl.fromTo('#card', c.from, Object.assign({}, c.to, { duration: c.duration, ease: c.ease }), c.at);
//     tl.seek(at);
//   });
//
// The callback takes the values alone: the composition already holds its own `tl` in
// scope, and a timeline handed in would mean the bridge guessing which of several a
// composition meant.
//
// Three things follow from that being the whole contract, and each is a decision that
// cost something to reach:
//
//   - **The declaration is timing, not animation.** GSAP still owns every property it
//     tweens -- it has to, because @hyperframes/producer renders by seeking
//     `window.__timelines.main` frame by frame, and a second engine writing the same
//     properties is the 2026-09-14 bug one level up. So this file resolves numbers and
//     the composition's own callback spends them. DialKit's timeline is the editor's
//     model and clock; it never touches the DOM.
//   - **The shape is DialKit's, deliberately.** `at`, `duration`, `from`, `to` and a
//     group of clips are exactly `dialkit/timeline`'s TimelineConfig, so the editor hands
//     the declaration to `parseTimelineConfig` rather than translating it. Anything that
//     would have to be translated is refused here instead of quietly reshaped.
//   - **The ease is the composition's and is NOT editable.** DialKit edits curves as
//     cubic-beziers and springs it samples itself; GSAP parses neither, and DialKit's own
//     guide warns its spring preview is not guaranteed to match another runtime frame for
//     frame. A curve the editor could drag but the render would not honour is worse than
//     no curve control, so `ease` passes through as the GSAP string the composition wrote.
//     Timing and endpoints are editable; the curve is code (Matteo, 2026-09-21).
//
// Pure, and generated into the bridge by server/dials.js the way the parameter rules are,
// so the shipped copy cannot drift from what is tested here (timeline.test.js).

// A clip name, and a group's. Reads as an identifier because it becomes a key on the
// object the callback is handed, so `v.card.slide` has to be writable as such.
export const TIMELINE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// DialKit reserves these at the top level of a timeline's values; a clip called `seek`
// would collide with the transport rather than animate anything.
export const TIMELINE_RESERVED = ['duration', 'time', 'playing', 'play', 'pause', 'replay', 'seek'];
// Enough lanes for anything anyone will read off a screen. A declaration past this is a
// composition that wants rewriting, and refusing it by name beats an unreadable editor.
export const MAX_CLIPS = 60;

// The declaration as the agent writes it -> a flat list of clips with resolved timing.
// Returns `{ error }` for anything it cannot place, named by its path, so a typo is a
// message in the console and not a lane that silently is not there.
export function normalizeTimeline(config, where = 'timeline') {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { error: `${where}: the timeline must be an object` };
  }
  const clips = [];
  const isClip = (v) => v && typeof v === 'object' && !Array.isArray(v) && typeof v.at === 'number';
  // One clip, wherever it sits. `group` is null at the top level and the layer's name
  // inside one; `key` is what the editor and the saved edits address it by.
  function readClip(name, group, value, at) {
    if (!TIMELINE_NAME_RE.test(name)) return { error: `${at}: a name must start with a letter and hold only letters, digits and _` };
    if (!group && TIMELINE_RESERVED.indexOf(name) !== -1) return { error: `${at}: "${name}" is reserved by the timeline's transport` };
    if (!(typeof value.at === 'number' && isFinite(value.at)) || value.at < 0) return { error: `${at}.at: a start time in seconds` };
    const hasDuration = value.duration !== undefined;
    if (hasDuration && !(typeof value.duration === 'number' && isFinite(value.duration) && value.duration > 0)) {
      return { error: `${at}.duration: a length in seconds, greater than zero` };
    }
    const ends = {};
    for (const end of ['from', 'to']) {
      if (value[end] === undefined) continue;
      if (!value[end] || typeof value[end] !== 'object' || Array.isArray(value[end])) return { error: `${at}.${end}: an object of properties` };
      const props = {};
      for (const [prop, v] of Object.entries(value[end])) {
        if (typeof v !== 'number' && typeof v !== 'string') return { error: `${at}.${end}.${prop}: a number or a string` };
        props[prop] = v;
      }
      ends[end] = props;
    }
    if (value.ease !== undefined && typeof value.ease !== 'string') return { error: `${at}.ease: the GSAP ease, as a string` };
    return {
      clip: {
        key: group ? `${group}.${name}` : name,
        group,
        name,
        label: typeof value.label === 'string' && value.label.trim() ? value.label.trim() : name,
        at: value.at,
        duration: hasDuration ? value.duration : 1,
        from: ends.from ?? {},
        to: ends.to ?? {},
        ...(value.ease !== undefined ? { ease: value.ease } : {}),
      },
    };
  }
  for (const [key, value] of Object.entries(config)) {
    if (key === 'duration') continue;
    const at = `${where}.${key}`;
    if (isClip(value)) {
      const read = readClip(key, null, value, at);
      if (read.error) return { error: read.error };
      clips.push(read.clip);
      continue;
    }
    // Not a clip and an object: a group of them, one level deep. Nesting further is
    // refused rather than flattened, because DialKit groups exactly one level and a
    // lane that quietly lost its parent is worse than a message.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (!TIMELINE_NAME_RE.test(key)) return { error: `${at}: a name must start with a letter and hold only letters, digits and _` };
      if (TIMELINE_RESERVED.indexOf(key) !== -1) return { error: `${at}: "${key}" is reserved by the timeline's transport` };
      const entries = Object.entries(value);
      if (!entries.length) return { error: `${at}: a layer must hold at least one clip` };
      for (const [name, clip] of entries) {
        if (!isClip(clip)) return { error: `${at}.${name}: a clip needs a numeric \`at\`` };
        const read = readClip(name, key, clip, `${at}.${name}`);
        if (read.error) return { error: read.error };
        clips.push(read.clip);
      }
      continue;
    }
    return { error: `${at}: a clip (with \`at\`) or a layer of clips` };
  }
  if (!clips.length) return { error: `${where}: no clips -- a timeline needs at least one` };
  if (clips.length > MAX_CLIPS) return { error: `${where}: ${clips.length} clips, more than the ${MAX_CLIPS} the editor draws` };
  const content = clips.reduce((end, c) => Math.max(end, c.at + c.duration), 0);
  // A declared duration is the editing window's MINIMUM, never a clamp: an edit that
  // pushes a clip past it grows the timeline rather than truncating the animation, which
  // is the same rule DialKit's own parser follows.
  const declared = typeof config.duration === 'number' && isFinite(config.duration) && config.duration > 0 ? config.duration : 0;
  return { duration: Math.max(declared, content), clips };
}

// The timing and endpoints a clip starts at, addressed by key -- what the node's saved
// edits are merged over, and what "reset" means.
export function timelineDefaults(clips) {
  const out = {};
  for (const clip of clips ?? []) out[clip.key] = { at: clip.at, duration: clip.duration, from: { ...clip.from }, to: { ...clip.to } };
  return out;
}

// Saved edits over the declaration, per clip and per property, ignoring anything the
// declaration no longer names. This is what makes a retimed clip survive the agent
// rewriting the composition: the edits live on the NODE, the clips come from the file,
// and a clip the new version dropped is forgotten rather than re-applied to nothing --
// the same rule `mergeValues` follows for parameters.
export function mergeTimeline(clips, saved) {
  const out = {};
  for (const clip of clips ?? []) {
    const was = saved && typeof saved === 'object' ? saved[clip.key] : null;
    const had = was && typeof was === 'object' ? was : {};
    const ends = {};
    for (const end of ['from', 'to']) {
      const props = {};
      for (const [prop, value] of Object.entries(clip[end] ?? {})) {
        const savedEnd = had[end] && typeof had[end] === 'object' ? had[end] : {};
        // Same type or the declaration wins: a number that came back as a string is a
        // stale edit from a version that meant something else by that name.
        props[prop] = prop in savedEnd && typeof savedEnd[prop] === typeof value ? savedEnd[prop] : value;
      }
      ends[end] = props;
    }
    const at = typeof had.at === 'number' && isFinite(had.at) && had.at >= 0 ? had.at : clip.at;
    const duration = typeof had.duration === 'number' && isFinite(had.duration) && had.duration > 0 ? had.duration : clip.duration;
    out[clip.key] = { at, duration, from: ends.from, to: ends.to };
  }
  return out;
}

// The flat values -> the nested object the composition's callback spends: `v.card.slide`,
// with the ease the declaration carried, because the callback hands both straight to GSAP.
export function clipTree(clips, values) {
  const out = {};
  for (const clip of clips ?? []) {
    const v = (values && values[clip.key]) || { at: clip.at, duration: clip.duration, from: clip.from, to: clip.to };
    const resolved = {
      key: clip.key,
      label: clip.label,
      at: v.at,
      duration: v.duration,
      end: v.at + v.duration,
      from: { ...v.from },
      to: { ...v.to },
      ease: clip.ease,
    };
    if (clip.group) {
      if (!out[clip.group]) out[clip.group] = {};
      out[clip.group][clip.name] = resolved;
    } else out[clip.name] = resolved;
  }
  return out;
}

// The window a clip occupies, and where the playhead should sit to SEE it: the middle,
// which is the one instant every clip is unambiguously mid-flight. This is what parks the
// playhead when a clip is opened for editing -- a value tuned at t=0 shows nothing at all
// when the thing it moves has not entered yet, which is the whole reason the editor has a
// playhead rather than a reset (Matteo, 2026-09-21).
export function parkTime(clip, time) {
  if (!clip) return time;
  const start = clip.at;
  const end = clip.at + clip.duration;
  if (typeof time === 'number' && time > start && time < end) return time;
  return start + clip.duration / 2;
}

// Which clips the playhead is inside, in declaration order. The editor asks this to say
// what exists at the instant being looked at.
export function activeClips(clips, time) {
  return (clips ?? []).filter((c) => time >= c.at && time <= c.at + c.duration);
}
