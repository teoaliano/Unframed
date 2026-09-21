import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Icon } from '@astryxdesign/core/Icon';
import { Text } from '@astryxdesign/core/Text';
import { HStack, StackItem } from '@astryxdesign/core/Stack';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import AgentPanel from '../agent/AgentPanel.jsx';
import Dials from './Dials.jsx';
import Timeline from './Timeline.jsx';
import { mergeTimeline } from '../../../server/timeline.js';
import { artifactUrl } from '../api.js';
import { NODE_ICONS } from '../nodes/nodeIcons.jsx';

// The editor: one artifact, full window, three columns -- the chats about it, the artifact
// itself, its parameters. Design: docs/superpowers/specs/2026-09-06-chats-and-tags-design.md,
// decision 8.
//
// It REPLACES the canvas rather than covering it (App.jsx renders one or the other): a
// canvas underneath would keep every node's frame and every clip alive for nothing, and
// the document does not care -- the server owns it, the tab only holds a replica, and
// the viewport is put back on the way out. The frame here is the same one the node
// shows, same origin, same sandbox (PageNode says why each attribute is there), just
// given the room it deserves and live from the start.
export default function Editor({ node, project, previewPort, onClose, onOpenExternal, onDials, onTimeline, onAsk, agent }) {
  // A motion's clips and the player's clock, both pushed up from the viewer. The editor
  // holds them rather than the Timeline component because the Parameters column needs
  // the selected clip too, and one owner beats two that have to agree.
  const [decl, setDecl] = useState(null);
  const [transport, setTransport] = useState({ t: 0, duration: 0, playing: false });
  // The selected clip by KEY, never by object: the clip objects are rebuilt whenever a
  // value changes, and a held object would go stale the first time anything was retimed.
  const [clipKey, setClipKey] = useState(null);
  // The artifact's frame. Dials and Timeline both talk to it directly (postMessage
  // through the viewer), which is why the ref lives here rather than inside a column.
  const frame = useRef(null);
  // Stable, so the parameters column is not rebuilt on every render of this one.
  const onDialsChange = useCallback((values) => onDials(node.id, values), [onDials, node.id]);
  const onTimelineChange = useCallback((values) => onTimeline(node.id, values), [onTimeline, node.id]);
  // What the composition declared, and where the player's clock is. The canvas has to
  // say hello first for the same reason the parameters column does: neither side knows
  // the other's origin until it has, and that is what lets every message be addressed to
  // a known origin rather than posted to "*". The viewer replays whatever it last heard.
  useEffect(() => {
    const el = frame.current;
    if (!el) return undefined;
    const hello = () => el.contentWindow?.postMessage({ type: 'unframed:dials:hello' }, '*');
    hello();
    el.addEventListener('load', hello);
    function onMessage(event) {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (data?.type === 'unframed:timeline') setDecl({ name: data.name, duration: data.duration, clips: data.clips, values: data.values });
      else if (data?.type === 'unframed:time') setTransport({ t: data.t ?? 0, duration: data.duration ?? 0, playing: !!data.playing });
    }
    window.addEventListener('message', onMessage);
    return () => {
      el.removeEventListener('load', hello);
      window.removeEventListener('message', onMessage);
    };
  }, [node.data?.file]);

  // The declaration lives in the file and the edits live on the node, so what the lanes
  // draw -- and what a clip's controls start at -- is one merged over the other. Same
  // rule as a parameter: a clip the new version of the composition dropped is forgotten
  // rather than re-applied to nothing (server/timeline.js).
  const clips = useMemo(() => {
    const declared = decl?.clips ?? [];
    const values = mergeTimeline(declared, node.data?.timeline);
    return declared.map((c) => ({ ...c, ...values[c.key] }));
  }, [decl, node.data?.timeline]);
  const clip = clips.find((c) => c.key === clipKey) ?? null;

  // Whatever was tuned has to reach the composition too, or the preview plays the file's
  // defaults while the lanes draw the edits. Sent once per announcement rather than on
  // every change: the composition already has the later ones, which is where they
  // came from.
  useEffect(() => {
    const saved = node.data?.timeline;
    if (!decl || !saved || !Object.keys(saved).length) return;
    frame.current?.contentWindow?.postMessage({ type: 'unframed:timeline:set', values: saved }, '*');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decl]);

  // A new version of the composition is a new set of clips: whatever was selected may
  // not exist any more, and a stale selection would park the playhead at a slice that is
  // no longer there.
  useEffect(() => setClipKey(null), [node.data?.file]);

  const post = useCallback((msg) => frame.current?.contentWindow?.postMessage(msg, '*'), []);
  const onSeek = useCallback((t) => post({ type: 'unframed:seek', t }), [post]);
  const onPlay = useCallback((playing) => post({ type: 'unframed:play', playing }), [post]);

  // Escape goes back to the canvas, unless it is typed into a field -- the composer and
  // the rename box own their own Escape.
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = e.target;
      if (el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const title = node.data?.title || node.data?.fileName?.replace(/\.html?$/i, '') || node.id;
  const src = node.data?.file && previewPort ? artifactUrl(previewPort, project, node) : '';
  const KindIcon = NODE_ICONS[node.type];

  return (
    <div className="editor" role="region" aria-label={`Editing ${title}`}>
      <aside className="editor-col">
        <AgentPanel {...agent} embedded />
      </aside>
      <section className="editor-stage">
        <header className="editor-head">
          <HStack gap={2} align="center">
            <IconButton variant="ghost" size="sm" label="Back to canvas" tooltip="Back to canvas (Esc)" icon={<Icon icon={ArrowLeft} />} onClick={onClose} />
            {KindIcon && <Icon icon={KindIcon} size="sm" />}
            <Text type="label">{title}</Text>
            <Text type="supporting" color="secondary">
              {node.type}
            </Text>
            <StackItem size="fill" />
            {src && <IconButton variant="ghost" size="sm" label="Open in a new tab" tooltip="Open in a new tab" icon={<Icon icon={ExternalLink} />} onClick={() => onOpenExternal(node.id)} />}
          </HStack>
        </header>
        <div className="editor-frame-wrap">
          {src ? (
            <iframe ref={frame} key={node.data.file} className="editor-frame" src={src} title={title} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" allow="" />
          ) : (
            <Text type="supporting" color="secondary" className="editor-hint">
              This {node.type} has no file yet — ask the agent to write one.
            </Text>
          )}
        </div>
        {/* Motions only: a page has no player and no clips, so there is no clock to
            draw and nothing to park. */}
        {node.type === 'motion' && src && (
          <Timeline
            frameRef={frame}
            duration={Math.max(decl?.duration ?? 0, transport.duration ?? 0)}
            time={transport.t}
            playing={transport.playing}
            clips={clips}
            selected={clipKey}
            onSelect={(c) => setClipKey(c?.key ?? null)}
            onSeek={onSeek}
            onPlay={onPlay}
          />
        )}
      </section>
      <aside className="editor-col">
        {/* Keyed by the FILE: a new version of the composition is a new set of parameters,
            so the panel is rebuilt rather than left showing the previous one's. */}
        <Dials
          key={node.data?.file || node.id}
          project={project}
          node={node}
          dials={node.data?.dials ?? null}
          onChange={onDialsChange}
          onAsk={onAsk}
          frameRef={frame}
          clip={clip}
          windowDuration={Math.max(decl?.duration ?? 0, transport.duration ?? 0)}
          onTimeline={onTimelineChange}
        />
      </aside>
    </div>
  );
}
