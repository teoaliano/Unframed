// node client/src/editor/lanes.test.js  (also runs as part of `npm test`)
//
// The timeline's geometry. Node components have no tests by design, which is exactly why
// this is not one: the arithmetic that decides where a bar lands and what time a click
// means is the part that can be wrong without looking wrong, so it lives outside the
// component and is pinned here.
import assert from 'node:assert/strict';
import { laneRows, barStyle, playheadLeft, timeAt, ticks, clock, clipDialConfig, clipEditFromDials } from './lanes.js';

// ---- rows: a layer's header before its members, in declaration order ----
{
  const clips = [
    { key: 'intro', group: null, name: 'intro' },
    { key: 'card.slide', group: 'card', name: 'slide' },
    { key: 'card.settle', group: 'card', name: 'settle' },
    { key: 'outro', group: null, name: 'outro' },
  ];
  const rows = laneRows(clips);
  assert.deepEqual(rows.map((r) => `${r.kind}:${r.key}`), [
    'clip:intro',
    'group:card',
    'clip:card.slide',
    'clip:card.settle',
    'clip:outro',
  ]);
  // The header carries its members, so a layer can be collapsed without re-walking.
  assert.deepEqual(rows[1].clips.map((c) => c.key), ['card.slide', 'card.settle']);
  assert.deepEqual(laneRows([]), []);
  assert.deepEqual(laneRows(undefined), []);
}

// ---- bars: a percentage of the track, clamped to it ----
{
  assert.deepEqual(barStyle({ at: 0, duration: 2 }, 4), { left: '0%', width: '50%' });
  assert.deepEqual(barStyle({ at: 1, duration: 1 }, 4), { left: '25%', width: '25%' });
  // An edit can push a clip past the declared window before the window has caught up; a
  // bar hanging off the end reads as a bug rather than as the timeline having grown.
  assert.deepEqual(barStyle({ at: 3, duration: 4 }, 4), { left: '75%', width: '25%' });
  // A clip of almost no length still has something to click.
  assert.equal(barStyle({ at: 0, duration: 0.0001 }, 10).width, '0.4%');
  assert.deepEqual(barStyle({ at: 0, duration: 1 }, 0), { left: '0%', width: '100%' }, 'no duration yet: treat the window as one second rather than divide by zero');
}

// ---- the playhead ----
{
  assert.equal(playheadLeft(1, 4), '25%');
  assert.equal(playheadLeft(-3, 4), '0%');
  assert.equal(playheadLeft(9, 4), '100%');
}

// ---- a click on the track -> a time ----
{
  assert.equal(timeAt(0, 400, 4), 0);
  assert.equal(timeAt(400, 400, 4), 4);
  assert.equal(timeAt(100, 400, 4), 1);
  // A pointer that leaves the track mid-drag holds the end rather than running past it.
  assert.equal(timeAt(-50, 400, 4), 0);
  assert.equal(timeAt(900, 400, 4), 4);
  assert.equal(timeAt(100, 0, 4), 0, 'a track with no width has no answer, not an infinite one');
}

// ---- the ruler ----
{
  // Roughly one mark per 90px, on an interval people read.
  const marks = ticks(4, 480);
  assert.deepEqual(marks, [0, 1, 2, 3, 4]);
  assert.equal(ticks(4, 480).at(-1), 4, 'the last mark is not lost to floating point');
  assert.deepEqual(ticks(1, 480), [0, 0.25, 0.5, 0.75, 1]);
  // A long timeline steps up rather than drawing a hundred marks.
  const long = ticks(120, 480);
  assert.ok(long.length <= 9, `${long.length} marks on a two-minute ruler`);
  assert.equal(long[1] - long[0], 30);
  assert.deepEqual(ticks(0, 480), [0, 0.25, 0.5, 0.75, 1], 'no duration yet: a one-second ruler, not an empty one');
}

// ---- the clock ----
{
  assert.equal(clock(0), '0.0s');
  assert.equal(clock(1.25), '1.3s');
  assert.equal(clock(-2), '0.0s');
  assert.equal(clock(61.5), '1:01.5');
  assert.equal(clock(125), '2:05.0');
}

// ---- a clip's own controls ----
{
  const clip = { key: 'card.slide', at: 0.5, duration: 1.2, from: { x: -400, opacity: 0 }, to: { x: 0, opacity: 1, ease: 'none' } };
  const config = clipDialConfig(clip, 3);
  assert.deepEqual(config.at, [0.5, 0, 3, 0.01]);
  assert.deepEqual(config.duration, [1.2, 0.05, 3, 0.01]);
  // A property whose range cannot be guessed from its value gets the known one...
  assert.deepEqual(config.from.opacity, [0, 0, 1, 0.01]);
  // ...and one that can gets room either side of what was declared.
  assert.deepEqual(config.from.x, [-400, -800, 800, 1]);
  // A string endpoint is a text field: GSAP takes "10rem" where a slider cannot.
  assert.deepEqual(config.to.ease, { type: 'text', default: 'none' });
  // An end the clip does not declare contributes no folder at all, rather than an empty one.
  assert.equal('from' in clipDialConfig({ at: 0, duration: 1, to: { x: 1 } }, 2), false);

  // The declared value always fits, even when it sits outside the natural range: refusing
  // to show a number the composition actually uses is worse than a slider that runs long.
  const loud = clipDialConfig({ at: 0, duration: 1, from: { opacity: 1.8 } }, 2);
  assert.deepEqual(loud.from.opacity, [1.8, 0, 1.8, 0.01]);
  // The window is never shorter than the clip in it.
  assert.deepEqual(clipDialConfig({ at: 4, duration: 1, from: {} }, 2).at, [4, 0, 5, 0.01]);
}

// The panel reports every control on every change; the document wants the four fields a
// clip is made of and nothing else.
{
  assert.deepEqual(clipEditFromDials({ at: 1, duration: 2, from: { x: 3 }, to: { x: 4 } }), {
    at: 1,
    duration: 2,
    from: { x: 3 },
    to: { x: 4 },
  });
  assert.deepEqual(clipEditFromDials({}), { at: 0, duration: 0.05 }, 'a clip of no length is still a clip');
  assert.deepEqual(clipEditFromDials({ at: 1, duration: 2, from: null }), { at: 1, duration: 2 });
}

console.log('lanes.test.js: ok');
