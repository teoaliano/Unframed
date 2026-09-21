import { useCallback, useEffect, useRef, useState } from 'react';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Icon } from '@astryxdesign/core/Icon';
import { Text } from '@astryxdesign/core/Text';
import { HStack, StackItem } from '@astryxdesign/core/Stack';
import { Play, Pause, SkipBack } from 'lucide-react';
import { parkTime } from '../../../server/timeline.js';
import { laneRows, barStyle, playheadLeft, timeAt, ticks, clock } from './lanes.js';

// The editor's timeline: a lane per animation, the playhead, and the one gesture that
// makes a parameter tunable at all -- putting the playhead where the thing you are
// tuning is actually on screen.
//
// Why this exists rather than DialKit's own dock, given the model IS DialKit's: the dock
// is fixed to the bottom of the viewport and brings its own transport, and this editor
// is three columns with a player that already has one. What is borrowed is the part
// worth borrowing -- the clip shape (`at`, `duration`, `from`, `to`, one level of
// grouping), which server/timeline.js keeps deliberately identical to DialKit's
// TimelineConfig so the clip's own controls can be DialKit's without translation.
//
// The clock is the PLAYER's, never ours. The composition's GSAP timeline is what a render
// seeks frame by frame, the player is what advances it, and a second clock here would be
// a second answer to "what time is it" that drifts the moment either side stalls. So this
// component owns no time of its own: it draws `time` as reported, and asks for a seek.
export default function Timeline({ frameRef, clips, duration, time, playing, selected, onSelect, onSeek, onPlay }) {
  const track = useRef(null);
  const [width, setWidth] = useState(480);

  // The ruler's marks depend on how wide the track actually is, so it is measured rather
  // than assumed -- the editor is a flexible column and this is the one number CSS
  // percentages cannot give us.
  useEffect(() => {
    const el = track.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    setWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  const seekAt = useCallback(
    (clientX) => {
      const rect = track.current?.getBoundingClientRect();
      if (!rect) return;
      onSeek(timeAt(clientX - rect.left, rect.width, duration));
    },
    [onSeek, duration],
  );

  // Scrub. Pointer capture rather than window listeners: the drag must keep following a
  // pointer that has left the track, and must end even if it is released outside.
  const onPointerDown = useCallback(
    (e) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      seekAt(e.clientX);
    },
    [seekAt],
  );
  const onPointerMove = useCallback(
    (e) => {
      if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) return;
      seekAt(e.clientX);
    },
    [seekAt],
  );

  // Selecting a clip parks the playhead inside it. This is the whole point of the
  // component: a value that only exists between 0.5s and 1.7s cannot be tuned at t=0,
  // where the thing it moves has not entered yet -- you turn the dial and the frame does
  // not change, which reads as a control that does nothing (Matteo, 2026-09-21).
  // `parkTime` leaves the playhead alone when it is already inside, so clicking the clip
  // you are already looking at does not jump the frame out from under you.
  const pick = useCallback(
    (clip) => {
      onSelect(clip.key === selected ? null : clip);
      if (clip.key !== selected) onSeek(parkTime(clip, time));
    },
    [onSelect, onSeek, selected, time],
  );

  if (!clips?.length) {
    return (
      <div className="editor-timeline editor-timeline--empty">
        <Text type="supporting" color="secondary">
          No timeline yet — ask the agent to declare this motion&apos;s clips.
        </Text>
      </div>
    );
  }

  const rows = laneRows(clips);
  const marks = ticks(duration, width);

  return (
    <div className="editor-timeline">
      <HStack gap={2} align="center" className="editor-timeline-bar">
        <IconButton
          variant="ghost"
          size="sm"
          label={playing ? 'Pause' : 'Play'}
          tooltip={playing ? 'Pause' : 'Play'}
          icon={<Icon icon={playing ? Pause : Play} />}
          onClick={() => onPlay(!playing)}
        />
        <IconButton variant="ghost" size="sm" label="Back to the start" tooltip="Back to the start" icon={<Icon icon={SkipBack} />} onClick={() => onSeek(0)} />
        <Text type="supporting" color="secondary" className="editor-timeline-clock">
          {clock(time)} / {clock(duration)}
        </Text>
        <StackItem size="fill" />
        {selected && (
          <Text type="supporting" color="secondary">
            {selected} — its values are in Parameters
          </Text>
        )}
      </HStack>

      <div className="editor-timeline-body">
        <div className="editor-timeline-names">
          <div className="editor-timeline-ruler-pad" />
          {rows.map((row) =>
            row.kind === 'group' ? (
              <div key={row.key} className="editor-timeline-name editor-timeline-name--group">
                <Text type="supporting">{row.label}</Text>
              </div>
            ) : (
              <button
                key={row.key}
                type="button"
                className={`editor-timeline-name${row.group ? ' editor-timeline-name--child' : ''}${row.key === selected ? ' is-selected' : ''}`}
                onClick={() => pick(row.clip)}
              >
                <Text type="supporting" color={row.key === selected ? undefined : 'secondary'}>
                  {row.clip.label}
                </Text>
              </button>
            ),
          )}
        </div>

        {/* One track, every lane inside it, so the ruler and the bars cannot disagree
            about where a second is -- they are the same box measured once. */}
        <div className="editor-timeline-track" ref={track} onPointerDown={onPointerDown} onPointerMove={onPointerMove}>
          <div className="editor-timeline-ruler">
            {marks.map((t) => (
              <span key={t} className="editor-timeline-tick" style={{ left: playheadLeft(t, duration) }}>
                {clock(t)}
              </span>
            ))}
          </div>
          {rows.map((row) =>
            row.kind === 'group' ? (
              <div key={row.key} className="editor-timeline-lane editor-timeline-lane--group" />
            ) : (
              <div key={row.key} className="editor-timeline-lane">
                <button
                  type="button"
                  className={`editor-timeline-clip${row.key === selected ? ' is-selected' : ''}`}
                  style={barStyle(row.clip, duration)}
                  title={`${row.clip.label} — ${clock(row.clip.at)} to ${clock(row.clip.at + row.clip.duration)}`}
                  // The bar must not scrub: a click on it means "show me this clip",
                  // which parks the playhead somewhere the drag would immediately undo.
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => pick(row.clip)}
                />
              </div>
            ),
          )}
          <div className="editor-timeline-playhead" style={{ left: playheadLeft(time, duration) }} />
        </div>
      </div>
    </div>
  );
}
