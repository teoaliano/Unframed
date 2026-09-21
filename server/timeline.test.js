// node server/timeline.test.js  (also runs as part of `npm test`)
//
// The clip declaration: what a motion says about WHEN each animation happens. The rules
// here are load-bearing twice over -- the editor draws its lanes from them and the
// composition builds its GSAP timeline from them -- and, like the parameter rules, they
// are GENERATED into the bridge that ships beside every composition. So the bridge is
// driven here too, against a stub window: a shipped copy that drifted from the tested
// definition is the one failure the generation exists to prevent.
import assert from 'node:assert/strict';
import { normalizeTimeline, timelineDefaults, mergeTimeline, clipTree, parkTime, activeClips, MAX_CLIPS } from './timeline.js';
import { bridgeSource } from './dials.js';

// ---- the declaration: clips, layers, and the window they need ----
{
  const { duration, clips, error } = normalizeTimeline({
    duration: 4,
    intro: { at: 0, duration: 0.5, to: { opacity: 1 } },
    card: {
      slide: { at: 0.5, duration: 1.2, from: { x: -400, opacity: 0 }, to: { x: 0, opacity: 1 }, ease: 'power3.out' },
      settle: { at: 1.7, duration: 0.4, label: 'Settle in', to: { scale: 1 } },
    },
  });
  assert.equal(error, undefined);
  assert.equal(duration, 4, 'the declared window wins while it is the longer one');
  assert.deepEqual(clips.map((c) => c.key), ['intro', 'card.slide', 'card.settle']);
  // A clip nested one level belongs to a layer, and its key is addressed through it --
  // that key is what a saved edit names, so it has to survive a rewrite unchanged.
  assert.equal(clips[1].group, 'card');
  assert.equal(clips[1].name, 'slide');
  assert.equal(clips[0].group, null);
  // The label is the name unless the declaration gave one.
  assert.equal(clips[1].label, 'slide');
  assert.equal(clips[2].label, 'Settle in');
  // The ease passes through as written: it is GSAP's string, and nothing here parses it.
  assert.equal(clips[1].ease, 'power3.out');
  assert.equal(clips[0].ease, undefined);
}

// A declared duration is a MINIMUM, never a clamp: content past it grows the window
// rather than being truncated, which is what keeps a retime from deleting animation.
{
  const short = normalizeTimeline({ duration: 1, a: { at: 0, duration: 3 } });
  assert.equal(short.duration, 3);
  const none = normalizeTimeline({ a: { at: 2, duration: 0.5 } });
  assert.equal(none.duration, 2.5, 'with no declared window it fits its content');
}

// ---- what is refused, and why each one is refused by name ----
{
  const bad = (config, re, why) => {
    const { error } = normalizeTimeline(config);
    assert.match(error ?? '', re, why);
  };
  bad(null, /must be an object/, 'not an object at all');
  bad({}, /no clips/, 'a timeline with nothing in it');
  bad({ a: 1 }, /a clip \(with `at`\) or a layer/, 'a bare value is neither');
  bad({ a: { at: -1 } }, /a start time in seconds/, 'time does not run backwards');
  bad({ a: { at: 0, duration: 0 } }, /greater than zero/, 'a clip of no length has no lane');
  bad({ a: { at: 0, to: { x: [] } } }, /a number or a string/, 'a property GSAP cannot take');
  bad({ a: { at: 0, ease: 4 } }, /the GSAP ease, as a string/, 'the ease is a name');
  bad({ '2fast': { at: 0 } }, /must start with a letter/, 'a key the callback could not write');
  // Reserved at the top level, because that is where DialKit puts the transport -- a clip
  // called `seek` would collide with the method rather than animate anything.
  bad({ seek: { at: 0 } }, /reserved by the timeline's transport/, 'a reserved clip name');
  bad({ layer: {} }, /at least one clip/, 'an empty layer');
  bad({ outer: { inner: { deeper: { at: 0 } } } }, /a clip needs a numeric `at`/, 'two levels of nesting');
  // A group name is reserved at the top level for the same reason a clip name is.
  bad({ duration: 2, time: { a: { at: 0 } } }, /reserved by the timeline's transport/, 'a reserved layer name');
  const many = {};
  for (let i = 0; i <= MAX_CLIPS; i += 1) many[`c${i}`] = { at: 0, duration: 1 };
  bad(many, new RegExp(`more than the ${MAX_CLIPS}`), 'more lanes than anyone can read');
}

// ---- saved edits survive the agent rewriting the composition ----
{
  const { clips } = normalizeTimeline({
    card: { slide: { at: 0, duration: 1.2, from: { x: -400 }, to: { x: 0 } } },
  });
  assert.deepEqual(timelineDefaults(clips), { 'card.slide': { at: 0, duration: 1.2, from: { x: -400 }, to: { x: 0 } } });

  const merged = mergeTimeline(clips, {
    'card.slide': { at: 0.4, duration: 2, from: { x: -900 } },
    // A clip the new version of the composition no longer declares is forgotten, rather
    // than re-applied to nothing. The edits live on the node; the clips come from the file.
    'card.gone': { at: 9, duration: 9 },
  });
  assert.deepEqual(merged, { 'card.slide': { at: 0.4, duration: 2, from: { x: -900 }, to: { x: 0 } } });

  // A stale edit whose type no longer matches loses to the declaration: the new version
  // means something else by that name, and honouring the old one hands GSAP nonsense.
  const retyped = mergeTimeline(clips, { 'card.slide': { at: 'soon', duration: -3, from: { x: '10rem' } } });
  assert.deepEqual(retyped['card.slide'], { at: 0, duration: 1.2, from: { x: -400 }, to: { x: 0 } });
}

// ---- what the composition's callback is handed ----
{
  const { clips } = normalizeTimeline({
    fade: { at: 0, duration: 0.5, to: { opacity: 1 } },
    card: { slide: { at: 0.5, duration: 1.2, from: { x: -400 }, to: { x: 0 }, ease: 'power3.out' } },
  });
  const tree = clipTree(clips, mergeTimeline(clips, { 'card.slide': { duration: 2 } }));
  // Nested exactly as declared, so `v.card.slide` is what the callback writes.
  assert.equal(tree.card.slide.duration, 2);
  assert.equal(tree.card.slide.at, 0.5);
  assert.equal(tree.card.slide.end, 2.5, 'the end is carried so a callback need not add it up');
  assert.equal(tree.card.slide.ease, 'power3.out');
  assert.deepEqual(tree.card.slide.from, { x: -400 });
  assert.equal(tree.fade.at, 0);
  assert.equal(tree.fade.ease, undefined);
}

// ---- the playhead: which clips exist now, and where to park to see one ----
{
  const { clips } = normalizeTimeline({ a: { at: 0, duration: 1 }, b: { at: 2, duration: 1 } });
  assert.deepEqual(activeClips(clips, 0.5).map((c) => c.key), ['a']);
  assert.deepEqual(activeClips(clips, 1.5).map((c) => c.key), [], 'the gap between two clips holds neither');
  assert.deepEqual(activeClips(clips, 1).map((c) => c.key), ['a'], 'the boundary counts as inside');

  // Parking is what stops a value being tuned at an instant where the thing it moves is
  // not on screen -- the whole reason the editor has a playhead and not a reset.
  assert.equal(parkTime(clips[1], 0), 2.5, 'outside the clip: the middle, where it is mid-flight');
  assert.equal(parkTime(clips[1], 2.2), 2.2, 'already inside: left exactly where it was');
  assert.equal(parkTime(clips[1], 2), 2.5, 'on the edge is not inside: nothing has moved yet');
  assert.equal(parkTime(null, 1.3), 1.3, 'no clip, no opinion');
}

// ---- the bridge that ships beside every composition ----
{
  const src = bridgeSource();
  // Driving the generated copy, not the module: this is the artefact that runs, and the
  // point of generating it is that the two cannot disagree.
  const run = (savedTimeline) => {
    const posted = [];
    const listeners = [];
    const win = {
      location: { origin: 'http://127.0.0.1:9' },
      addEventListener: (type, fn) => type === 'message' && listeners.push(fn),
      __hfVariables: savedTimeline ? { unframedTimeline: savedTimeline } : undefined,
    };
    win.parent = { postMessage: (msg) => posted.push(msg) };
    // eslint-disable-next-line no-new-func
    new Function('window', 'console', src)(win, { error() {} });
    return { win, posted, deliver: (data) => listeners.forEach((fn) => fn({ source: win.parent, origin: 'http://127.0.0.1:5173', data })) };
  };

  {
    const { win, posted, deliver } = run({ 'card.slide': { duration: 2 } });
    const built = [];
    const config = { duration: 3, card: { slide: { at: 0, duration: 1.2, from: { x: -400 }, to: { x: 0 }, ease: 'power3.out' } } };
    const controller = win.unframed.timeline('Scene', config, (v) => built.push(v));

    // Built BEFORE it is announced: a render captures its first frame without ever
    // hearing from a canvas, so the saved timing has to be in the timeline already.
    assert.equal(built.length, 1);
    assert.equal(built[0].card.slide.duration, 2, 'the saved edit reached the composition');
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'unframed:timeline');
    assert.equal(posted[0].duration, 3);
    assert.deepEqual(posted[0].clips.map((c) => c.key), ['card.slide']);
    assert.equal(posted[0].values['card.slide'].duration, 2);

    // A retime from the editor rebuilds in place and keeps every value it did not name.
    deliver({ type: 'unframed:timeline:set', values: { 'card.slide': { at: 0.5 } } });
    assert.equal(built.length, 2);
    assert.equal(built[1].card.slide.at, 0.5);
    assert.equal(built[1].card.slide.duration, 2, 'the earlier edit was not reset by a partial update');
    assert.equal(posted.length, 1, 'a retime the editor asked for is not announced back at it');

    // The controller is the composition's own handle on the same path.
    controller.set({ 'card.slide': { duration: 0.8 } });
    assert.equal(built[2].card.slide.duration, 0.8);
    assert.equal(built[2].card.slide.at, 0.5);
  }

  // A declaration that cannot be placed says so and registers nothing, rather than
  // leaving a lane that is not there and a timeline nobody built.
  {
    const { win, posted } = run(null);
    assert.equal(win.unframed.timeline('Scene', { a: { at: 0, to: { x: [] } } }, () => {}), null);
    assert.equal(posted.length, 0);
  }

  // A message from anywhere but our framer is not ours, whatever it says. Both halves of
  // the rule are checked, because each one alone lets the other through: a page on another
  // loopback port is the right SOURCE only if it framed us, and a hostile origin is
  // refused even when it manages to be the parent.
  {
    const posted = [];
    const listeners = [];
    const win = {
      location: { origin: 'http://127.0.0.1:9' },
      addEventListener: (type, fn) => type === 'message' && listeners.push(fn),
    };
    win.parent = { postMessage: (msg) => posted.push(msg) };
    // eslint-disable-next-line no-new-func
    new Function('window', 'console', src)(win, { error() {} });
    const built = [];
    win.unframed.timeline('Scene', { a: { at: 0, duration: 1, to: { x: 1 } } }, (v) => built.push(v));
    assert.equal(built.length, 1);

    const retime = { type: 'unframed:timeline:set', values: { a: { at: 5 } } };
    const deliver = (event) => listeners.forEach((fn) => fn(event));
    deliver({ source: {}, origin: 'http://127.0.0.1:5173', data: retime });
    assert.equal(built.length, 1, 'a loopback origin that is not our framer is refused');
    deliver({ source: win.parent, origin: 'https://evil.example', data: retime });
    assert.equal(built.length, 1, 'our framer is refused from an origin that is not loopback or ours');
    deliver({ source: win.parent, origin: 'http://localhost:5173', data: retime });
    assert.equal(built.length, 2, 'our framer, on a loopback page: this one is ours');
    assert.equal(built[1].a.at, 5);
  }

  // A composition opened as the top-level page: nothing to announce to, and it still
  // builds itself from its defaults.
  {
    const posted = [];
    const win = { location: { origin: 'http://127.0.0.1:9' }, addEventListener() {} };
    win.parent = win;
    // eslint-disable-next-line no-new-func
    new Function('window', 'console', src)(win, { error() {} });
    let built = null;
    win.unframed.timeline('Scene', { a: { at: 0, duration: 1, from: { x: 1 } } }, (v) => (built = v));
    assert.equal(built.a.duration, 1);
    assert.equal(posted.length, 0);
  }
}

console.log('timeline.test.js: ok');
