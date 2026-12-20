import { useEffect, useMemo, useRef, useState } from 'react';
import { isRollNoteType } from '../core/chart/operations';
import {
  buildPlaybackTimeline,
  computeNoteScreenX,
  getBpmAtTime,
  rationalToSeconds,
  type PlaybackNote,
} from '../core/playback/timeline';
import { TaikoSoundEngine, type TaikoHitSound } from '../core/playback/soundEngine';
import type { Rational } from '../core/timing/rational';
import { useChartStore } from '../store/chartStore';

interface AutoPlayLanePanelProps {
  cursorPosition: Rational;
  onClose: () => void;
}

const LEAD_IN_SEC = 1.2;
const AUTO_ROLL_INTERVAL_SEC = 1 / 16; // 16 hits/sec for auto-roll
const WINDOW_LANE_WIDTH_RATIO = 0.74;
const WINDOW_LANE_HEIGHT_RATIO = 0.181;
const HUD_HEIGHT_PX = 20;
const MAX_LANE_HEIGHT_PX = 180;
const BIG_NOTE_DIAMETER_RATIO = 0.759;
const SMALL_NOTE_DIAMETER_RATIO = 0.509;

interface HitFlash {
  color: string;
  timeMs: number;
  big: boolean;
}

function formatTimeMMSS(sec: number): string {
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

export function AutoPlayLanePanel({ cursorPosition, onClose }: AutoPlayLanePanelProps) {
  const project = useChartStore((s) => s.project);
  const timeline = useMemo(() => (project ? buildPlaybackTimeline(project) : null), [project]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const soundEngineRef = useRef<TaikoSoundEngine | null>(null);

  const [stageWidth, setStageWidth] = useState(960);
  const [windowSize, setWindowSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
  }));
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentSec, setCurrentSec] = useState(-LEAD_IN_SEC);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [audioReady, setAudioReady] = useState(false);

  const playStateRef = useRef({
    isPlaying: false,
    currentSec: -LEAD_IN_SEC,
    lastFrameMs: 0,
    playbackRate: 1.0,
    lastRollHitSec: -999,
    combo: 0,
    flashes: [] as HitFlash[],
  });

  // Initialize & dispose Web Audio sound engine
  useEffect(() => {
    const engine = new TaikoSoundEngine();
    soundEngineRef.current = engine;
    return () => {
      engine.dispose();
      soundEngineRef.current = null;
    };
  }, []);

  useEffect(() => {
    soundEngineRef.current?.setVolume(volume);
  }, [volume]);

  useEffect(() => {
    soundEngineRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    playStateRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  // Reset playback when project changes substantially
  useEffect(() => {
    playStateRef.current.isPlaying = false;
    setIsPlaying(false);
  }, [project]);

  // Track window dimensions so lane aspect matches (windowWidth * 74.0%) : (windowHeight * 18.1%)
  useEffect(() => {
    const handleResize = () => {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Observe stage width and compute exact (74.0% windowW : 18.1% windowH) lane dimensions
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setStageWidth(Math.floor(entry.contentRect.width));
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const targetAspect =
    (windowSize.width * WINDOW_LANE_WIDTH_RATIO) /
    Math.max(1, windowSize.height * WINDOW_LANE_HEIGHT_RATIO);
  const laneHeight = Math.max(
    64,
    Math.min(MAX_LANE_HEIGHT_PX, Math.floor(stageWidth / targetAspect)),
  );
  const laneWidth = Math.min(stageWidth, Math.round(laneHeight * targetAspect));
  const totalCanvasHeight = HUD_HEIGHT_PX + laneHeight;

  // Main animation + auto-play audio scheduling loop
  useEffect(() => {
    if (!timeline) return;

    let rafId = 0;

    const triggerNoteSound = (note: PlaybackNote, nowMs: number) => {
      const engine = soundEngineRef.current;
      let sound: TaikoHitSound | null = null;
      let flashColor = '#ef4444';
      let isBig = false;

      if (note.type === 'don') {
        sound = 'don';
        flashColor = '#ef4444';
      } else if (note.type === 'bigDon') {
        sound = 'bigDon';
        flashColor = '#ef4444';
        isBig = true;
      } else if (note.type === 'ka') {
        sound = 'ka';
        flashColor = '#38bdf8';
      } else if (note.type === 'bigKa') {
        sound = 'bigKa';
        flashColor = '#38bdf8';
        isBig = true;
      }

      if (sound) {
        engine?.play(sound);
        playStateRef.current.combo += 1;
        playStateRef.current.flashes.push({ color: flashColor, timeMs: nowMs, big: isBig });
      }
    };

    const renderFrame = (nowMs: number) => {
      const st = playStateRef.current;

      if (st.isPlaying) {
        const dtReal = st.lastFrameMs > 0 ? Math.min(0.05, (nowMs - st.lastFrameMs) / 1000) : 0;
        const prevSec = st.currentSec;
        const nextSec = prevSec + dtReal * st.playbackRate;
        st.currentSec = nextSec;
        st.lastFrameMs = nowMs;

        // Trigger auto-play SE for notes passing through judge circle in (prevSec, nextSec]
        for (const note of timeline.notes) {
          if (note.type === 'bomb') continue;

          if (!isRollNoteType(note.type)) {
            if (note.timeSec > prevSec && note.timeSec <= nextSec) {
              triggerNoteSound(note, nowMs);
            }
          } else if (note.endTimeSec !== undefined) {
            if (nextSec >= note.timeSec && nextSec <= note.endTimeSec) {
              if (note.type === 'balloon' || note.type === 'specialRoll') {
                const hits = note.hitCount ?? 5;
                const dur = Math.max(0.05, note.endTimeSec - note.timeSec);
                const interval = Math.max(0.045, Math.min(AUTO_ROLL_INTERVAL_SEC, dur / hits));
                if (nextSec - st.lastRollHitSec >= interval) {
                  soundEngineRef.current?.play('don');
                  st.lastRollHitSec = nextSec;
                  st.flashes.push({ color: '#fb923c', timeMs: nowMs, big: false });
                }
              } else {
                // Yellow roll / big roll
                if (nextSec - st.lastRollHitSec >= AUTO_ROLL_INTERVAL_SEC) {
                  soundEngineRef.current?.play(note.type === 'bigRoll' ? 'bigDon' : 'don');
                  st.lastRollHitSec = nextSec;
                  st.flashes.push({
                    color: '#facc15',
                    timeMs: nowMs,
                    big: note.type === 'bigRoll',
                  });
                }
              }
            }
          }
        }

        // Stop automatically at end of chart
        if (nextSec >= timeline.totalDurationSec) {
          st.isPlaying = false;
          setIsPlaying(false);
        }

        setCurrentSec(nextSec);
      }

      // Draw Taiko arcade-style lane on canvas (exact 74 : 19.6 aspect ratio)
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const dpr = window.devicePixelRatio || 1;
          canvas.width = Math.floor(laneWidth * dpr);
          canvas.height = Math.floor(totalCanvasHeight * dpr);
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          const judgeX = laneWidth * 0.087;
          const laneRightX = laneWidth;
          const laneTop = HUD_HEIGHT_PX;
          const laneH = laneHeight;
          const laneY = laneTop + laneH / 2;
          const bigRadius = (laneH * BIG_NOTE_DIAMETER_RATIO) / 2;
          const smallRadius = (laneH * SMALL_NOTE_DIAMETER_RATIO) / 2;
          const t = st.currentSec;

          // Check GOGO TIME at current playback time
          const inGogo = timeline.gogoIntervals.some((iv) => t >= iv.startSec && t <= iv.endSec);

          // Outer frame
          ctx.fillStyle = '#090d16';
          ctx.fillRect(0, 0, laneWidth, totalCanvasHeight);

          // Lane track
          ctx.fillStyle = inGogo ? '#3b2410' : '#262b36';
          ctx.fillRect(0, laneTop, laneWidth, laneH);
          if (inGogo) {
            const grad = ctx.createLinearGradient(0, laneTop, 0, laneTop + laneH);
            grad.addColorStop(0, 'rgba(251, 146, 60, 0.35)');
            grad.addColorStop(0.5, 'rgba(250, 204, 21, 0.16)');
            grad.addColorStop(1, 'rgba(251, 146, 60, 0.35)');
            ctx.fillStyle = grad;
            ctx.fillRect(0, laneTop, laneWidth, laneH);
          }

          // Top / bottom borders
          ctx.strokeStyle = inGogo ? '#f59e0b' : '#475569';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(0, laneTop);
          ctx.lineTo(laneWidth, laneTop);
          ctx.moveTo(0, laneTop + laneH);
          ctx.lineTo(laneWidth, laneTop + laneH);
          ctx.stroke();

          // Judge target circle (outer matches big note 75.9%, inner matches small note 50.9%)
          ctx.beginPath();
          ctx.arc(judgeX, laneY, bigRadius, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
          ctx.fill();
          ctx.strokeStyle = inGogo ? '#fde047' : '#cbd5e1';
          ctx.lineWidth = 3;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(judgeX, laneY, smallRadius, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
          ctx.lineWidth = 2;
          ctx.stroke();

          // Active hit flash rings
          st.flashes = st.flashes.filter((f) => nowMs - f.timeMs < 180);
          for (const f of st.flashes) {
            const progress = (nowMs - f.timeMs) / 180;
            const alpha = 1 - progress;
            const radius = (f.big ? bigRadius : smallRadius) + progress * 24;
            ctx.beginPath();
            ctx.arc(judgeX, laneY, radius, 0, Math.PI * 2);
            ctx.strokeStyle = f.color;
            ctx.globalAlpha = alpha * 0.85;
            ctx.lineWidth = f.big ? 5 : 3;
            ctx.stroke();
            ctx.globalAlpha = 1;
          }

          // Barlines
          for (const bl of timeline.barlines) {
            if (!bl.visible) continue;
            const bx = computeNoteScreenX(bl.timeSec, t, bl.scrollTimeSec, judgeX, laneRightX);
            if (bx < -20 || bx > laneRightX + 20) continue;
            ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(bx, laneTop);
            ctx.lineTo(bx, laneTop + laneH);
            ctx.stroke();
          }

          // Notes: render from latest to earliest so earlier-arriving notes sit on the top layer!
          for (let i = timeline.notes.length - 1; i >= 0; i--) {
            const note = timeline.notes[i]!;

            if (isRollNoteType(note.type) && note.endTimeSec !== undefined) {
              if (t > note.endTimeSec) continue;
              const rawStartX = computeNoteScreenX(
                note.timeSec,
                t,
                note.scrollTimeSec,
                judgeX,
                laneRightX,
              );
              const endX = computeNoteScreenX(
                note.endTimeSec,
                t,
                note.scrollTimeSec,
                judgeX,
                laneRightX,
              );
              const startX =
                note.type === 'balloon' || note.type === 'specialRoll'
                  ? Math.max(judgeX, rawStartX)
                  : rawStartX;
              if (endX < -bigRadius - 20 || startX > laneRightX + bigRadius + 20) continue;

              const radius = note.type === 'bigRoll' ? bigRadius : smallRadius;
              const color =
                note.type === 'balloon'
                  ? '#fb923c'
                  : note.type === 'specialRoll'
                    ? '#e879f9'
                    : '#facc15';

              if (note.type === 'roll' || note.type === 'bigRoll') {
                const leftX = Math.min(startX, endX);
                const rightX = Math.max(startX, endX);
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.roundRect(
                  leftX,
                  laneY - radius,
                  Math.max(radius * 2, rightX - leftX),
                  radius * 2,
                  radius,
                );
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 2.5;
                ctx.stroke();

                ctx.beginPath();
                ctx.arc(startX, laneY, radius, 0, Math.PI * 2);
                ctx.fillStyle = color;
                ctx.fill();
                ctx.stroke();
              } else {
                // Balloon / special roll
                ctx.beginPath();
                ctx.arc(startX, laneY, smallRadius * 1.15, 0, Math.PI * 2);
                ctx.fillStyle = color;
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 2.5;
                ctx.stroke();

                const totalHits = note.hitCount ?? 5;
                const progress =
                  t <= note.timeSec
                    ? 0
                    : Math.min(
                        1,
                        (t - note.timeSec) / Math.max(0.05, note.endTimeSec - note.timeSec),
                      );
                const remaining = Math.max(0, Math.ceil(totalHits * (1 - progress)));
                ctx.fillStyle = '#0f172a';
                ctx.font = `bold ${Math.max(12, Math.round(smallRadius * 0.7))}px sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(remaining), startX, laneY);
                ctx.textAlign = 'start';
                ctx.textBaseline = 'alphabetic';
              }
              continue;
            }

            // Single note: disappear once hit in auto-play
            if (t >= note.timeSec) continue;
            const x = computeNoteScreenX(note.timeSec, t, note.scrollTimeSec, judgeX, laneRightX);
            if (x < -bigRadius - 10 || x > laneRightX + bigRadius + 10) continue;

            const isBig = note.type === 'bigDon' || note.type === 'bigKa';
            const radius = isBig ? bigRadius : smallRadius;
            const fill =
              note.type === 'ka' || note.type === 'bigKa'
                ? '#38bdf8'
                : note.type === 'bomb'
                  ? '#581c87'
                  : '#ef4444';

            ctx.beginPath();
            ctx.arc(x, laneY, radius, 0, Math.PI * 2);
            ctx.fillStyle = fill;
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = isBig ? 3.5 : 2.5;
            ctx.stroke();

            if (note.type === 'bomb') {
              ctx.fillStyle = '#ffffff';
              ctx.font = `bold ${Math.max(12, Math.round(smallRadius * 0.7))}px sans-serif`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText('B', x, laneY);
              ctx.textAlign = 'start';
              ctx.textBaseline = 'alphabetic';
            }
          }

          // HUD overlay along the top bar above the lane
          const curBpm = getBpmAtTime(Math.max(0, t), timeline.bpmSegments);
          ctx.fillStyle = '#f8fafc';
          ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Menlo, monospace';
          const hudText = `BPM ${curBpm.toFixed(1)}   COMBO ${st.combo}${inGogo ? '   GOGO!' : ''}   ${
            t < 0 ? `WAIT ${Math.abs(t).toFixed(1)}s` : formatTimeMMSS(t)
          }`;
          ctx.fillText(hudText, 10, 14);
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [timeline, laneWidth, laneHeight, totalCanvasHeight]);

  if (!timeline) return null;

  const startPlaybackFrom = async (startSec: number) => {
    try {
      await soundEngineRef.current?.preload();
      setAudioReady(true);
    } catch {
      // Continue visual playback even if AudioContext is blocked
    }
    const st = playStateRef.current;
    st.currentSec = startSec;
    st.lastFrameMs = performance.now();
    st.lastRollHitSec = startSec - 1;
    st.combo = timeline.notes.filter(
      (n) => !isRollNoteType(n.type) && n.type !== 'bomb' && n.timeSec <= startSec,
    ).length;
    st.isPlaying = true;
    setCurrentSec(startSec);
    setIsPlaying(true);
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      playStateRef.current.isPlaying = false;
      setIsPlaying(false);
    } else {
      const resumeAt =
        playStateRef.current.currentSec >= timeline.totalDurationSec - 0.1
          ? -LEAD_IN_SEC
          : playStateRef.current.currentSec;
      void startPlaybackFrom(resumeAt);
    }
  };

  const handleStop = () => {
    playStateRef.current.isPlaying = false;
    playStateRef.current.currentSec = -LEAD_IN_SEC;
    playStateRef.current.combo = 0;
    setIsPlaying(false);
    setCurrentSec(-LEAD_IN_SEC);
  };

  const handlePlayFromCursor = () => {
    const cursorSec = rationalToSeconds(cursorPosition, timeline.bpmSegments);
    void startPlaybackFrom(Math.max(-LEAD_IN_SEC, cursorSec - 0.8));
  };

  const handleSeek = (nextSec: number) => {
    playStateRef.current.currentSec = nextSec;
    playStateRef.current.lastRollHitSec = nextSec - 1;
    playStateRef.current.combo = timeline.notes.filter(
      (n) => !isRollNoteType(n.type) && n.type !== 'bomb' && n.timeSec <= nextSec,
    ).length;
    setCurrentSec(nextSec);
  };

  return (
    <section className="autoplay-panel">
      <div className="autoplay-controls">
        <div className="toolbar-group">
          <strong className="autoplay-title">オート演奏 疑似レーン</strong>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleTogglePlay}>
            {isPlaying ? '⏸ 一時停止' : '▶ 再生'}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleStop}>
            ⏹ 先頭
          </button>
          <button type="button" className="btn btn-sm" onClick={handlePlayFromCursor}>
            カーソル付近から再生
          </button>
        </div>

        <div className="toolbar-group">
          <label className="toolbar-label">
            速度
            <select
              className="toolbar-select"
              value={playbackRate}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
            >
              <option value={0.5}>0.5x</option>
              <option value={0.75}>0.75x</option>
              <option value={1}>1.0x</option>
              <option value={1.25}>1.25x</option>
            </select>
          </label>

          <label className="toolbar-label">
            SE音量
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              style={{ width: 72 }}
            />
          </label>
          <button
            type="button"
            className={`btn btn-sm ${muted ? 'btn-danger' : ''}`}
            onClick={() => setMuted((m) => !m)}
          >
            {muted ? '🔇 ミュート中' : audioReady ? '🔊 SE ON' : '🔊 SE'}
          </button>
        </div>

        <div className="toolbar-group" style={{ flex: 1, minWidth: 160 }}>
          <span className="scrollbar-hint">{formatTimeMMSS(currentSec)}</span>
          <input
            type="range"
            min={-LEAD_IN_SEC}
            max={timeline.totalDurationSec}
            step={0.05}
            value={Math.min(timeline.totalDurationSec, Math.max(-LEAD_IN_SEC, currentSec))}
            onChange={(e) => handleSeek(Number(e.target.value))}
            className="timeline-range"
            aria-label="再生シークバー"
          />
          <span className="scrollbar-hint">{formatTimeMMSS(timeline.totalDurationSec)}</span>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>

      <div className="autoplay-canvas-stage" ref={containerRef}>
        <div
          className="autoplay-canvas-wrap"
          style={{ width: laneWidth, height: totalCanvasHeight }}
        >
          <canvas
            ref={canvasRef}
            className="autoplay-canvas"
            style={{ width: laneWidth, height: totalCanvasHeight }}
          />
        </div>
      </div>
    </section>
  );
}
