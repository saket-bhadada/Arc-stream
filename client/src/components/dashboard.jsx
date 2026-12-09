// client/src/components/dashboard.jsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { usePlayerStore } from '../store/playerStore';
import {
  NODE_BASE,
  fetchTrackVectors,
  requestBuffer,
  requestPromptDj,
} from '../services/arcApi';
import {
  EASE_OUT_EXPO,
  SPRING_ELASTIC,
  SPRING_SHARED_ELEMENT,
  SPRING_SNAPPY,
  activationRadialVariants,
  ambientGlowVariants,
  deckCardVariants,
  directionalViewVariants,
  getEnergyTheme,
  miniPlayerVariants,
  scrollRevealVariants,
  segmentedContentVariants,
  topBorderSweepVariants,
} from '../utils/animations';
import FocusModeOverlay from './FocusModeOverlay';
import VectorRadarChart from './VectorRadarChart';
import QueueTray from './QueueTray';
import PlaylistGenerator from './PlaylistGenerator'; // Phase 8
import LlmPromptGenerator from './LlmPromptGenerator';
import TrajectoryGraph from './TrajectoryGraph';

const SPOTIFY_BASE = 'https://api.spotify.com/v1';

// LSTM was trained on 5-step windows, so inference uses the last 5 tracks.
const SEQ_LEN = 5;
const MIN_SEQ_LEN = 5; // server accepts 5–9
const AUTO_DJ_THRESHOLD_MS = 25_000;
const AUTO_DJ_TICK_MS = 1000;

const NAV_TABS = [
  { id: 'deck', label: 'Deck', title: 'Live AI DJ Deck' },
  { id: 'prompt', label: '✨ AI Prompt DJ', title: 'Design a playlist from natural language vibe prompt using LLM' },
  { id: 'planner', label: 'Playlist planner', title: 'Plan energy curve & trajectory' },
];

const spotifyErrorMessage = async (res, action) => {
  const body = await res.json().catch(() => ({}));
  const reason = body?.error?.reason || body?.reason;
  const detail = body?.error?.message || reason || body?.message;
  const premiumHint = res.status === 403
    ? ' Spotify playback requires Premium, and Spotify Development Mode may require this account to be allowlisted. If access was just granted, log out and sign in again to renew playback scopes.'
    : '';
  const error = new Error(`${action} failed (${res.status})${detail ? `: ${detail}` : ''}.${premiumHint}`);
  error.status = res.status;
  error.reason = reason;
  return error;
};

const isPlaybackForbidden = (error) => (
  error?.status === 403
  || error?.reason === 'PREMIUM_REQUIRED'
);

// ── Cookie-driven refresh helper ────────────────────────────────────────────
const refreshAccessToken = async () => {
  const res = await fetch(`${NODE_BASE}/refresh`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) throw new Error('Token refresh failed');
  return res.json();
};

const logoutRequest = async () => {
  await fetch(`${NODE_BASE}/logout`, {
    method: 'POST',
    credentials: 'include',
  });
};

// ── Spotify service functions ────────────────────────────────────────────────
const transferPlayback = async (deviceId, accessToken, play = false) => {
  const res = await fetch(`${SPOTIFY_BASE}/me/player`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ device_ids: [deviceId], play }),
  });
  if (!res.ok && res.status !== 204) {
    throw await spotifyErrorMessage(res, 'Transfer playback');
  }
};

// Starts audio on the given device. Transferring with nothing playing leaves
// the SDK idle, so the UI keeps showing "Nothing Playing".
const startPlayback = async (deviceId, accessToken, uris) => {
  const res = await fetch(`${SPOTIFY_BASE}/me/player/play?device_id=${deviceId}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ uris }),
  });
  if (!res.ok && res.status !== 204) {
    throw await spotifyErrorMessage(res, 'Start playback');
  }
};

const fetchPlaybackQueue = async (accessToken) => {
  const res = await fetch(`${SPOTIFY_BASE}/me/player/queue`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw await spotifyErrorMessage(res, 'Fetch playback queue');
  return res.json();
};

const enqueueTrack = async (deviceId, accessToken, uri) => {
  const res = await fetch(
    `${SPOTIFY_BASE}/me/player/queue?uri=${encodeURIComponent(uri)}&device_id=${deviceId}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (!res.ok && res.status !== 204) {
    throw await spotifyErrorMessage(res, 'Add track to playback queue');
  }
};

// Uses whatever is already playing on the user's Spotify (phone/desktop) as the
// starting track: seeds the store so the UI + LSTM history have it immediately,
// then transfers playback (keeping position) onto the Arc-Stream device.
const fetchPlaybackState = async (token) => {
  let lastErr = null;
  for (const path of ['/me/player', '/me/player/currently-playing']) {
    const res = await fetch(`${SPOTIFY_BASE}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 204) return { empty: true };
    if (res.ok) return { state: await res.json() };
    const body = await res.json().catch(() => ({}));
    lastErr = { status: res.status, message: body?.error?.message ?? '' };
  }
  return { error: lastErr };
};

const fetchRecentlyPlayedTrack = async (accessToken) => {
  const res = await fetch(`${NODE_BASE}/api/ai/recently-played`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: accessToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || `Recently played lookup failed (${res.status})`);
  }
  return data.track ?? null;
};

const adoptCurrentPlayback = async (deviceId, onTransferForbidden) => {
  const st = usePlayerStore.getState();
  try {
    let token = st.accessToken;
    let result = await fetchPlaybackState(st.accessToken);

    if (result.error?.status === 401 || result.error?.status === 403) {
      try {
        const data = await refreshAccessToken();
        const fresh = data?.accessToken ?? data?.access_token;
        if (fresh) {
          token = fresh;
          st.updateAccessToken(fresh, data.expires_in);
          result = await fetchPlaybackState(fresh);
        }
      } catch {
        /* fall through to warning */
      }
    }

    if (result.empty) {
      const lastPlayedTrack = await fetchRecentlyPlayedTrack(token);
      if (!lastPlayedTrack) {
        console.log('[Arc-Stream] Spotify has no active playback or recently played track.');
        return;
      }

      console.log('[Arc-Stream] Selected most recently played Spotify track:', lastPlayedTrack.name);
      st.setCurrentTrack(lastPlayedTrack);
      st.setIsPlaying(false);
      st.setPosition(0);
      st.setDuration(lastPlayedTrack.duration_ms ?? 0);
      st.registerPlayedTrack(lastPlayedTrack);
      return;
    }
    if (result.error) {
      console.warn(
        `[Arc-Stream] Can't read current Spotify playback (${result.error.status} ${result.error.message}). ` +
        'Usually: your Spotify account is not added under User Management in the Spotify Developer ' +
        'Dashboard (Development Mode), or you need to log out and back in to grant playback scopes.',
      );
      await transferPlayback(deviceId, token, false);
      usePlayerStore.getState().setIsActive(true);
      console.log('[Arc-Stream] Transferred playback to Arc-Stream device.');
      return;
    }
    const state = result.state;
    const track = state?.item;
    if (!track || track.type !== 'track') {
      if (state?.device?.id !== deviceId) {
        await transferPlayback(deviceId, token, false);
        console.log('[Arc-Stream] Transferred playback to Arc-Stream device.');
      }
      usePlayerStore.getState().setIsActive(true);
      return;
    }

    console.log('[Arc-Stream] Adopting current Spotify track:', track.name);
    st.setCurrentTrack(track);
    st.setIsPlaying(!!state.is_playing);
    st.setPosition(state.progress_ms ?? 0);
    st.setDuration(track.duration_ms ?? 0);
    st.registerPlayedTrack(track);

    if (state.device?.id !== deviceId) {
      await transferPlayback(deviceId, token, false);
      console.log('[Arc-Stream] Transferred current playback to Arc-Stream device.');
    }
    usePlayerStore.getState().setIsActive(true);
  } catch (err) {
    console.error('[Arc-Stream] Could not initialize playback on Arc-Stream:', err);
    if (isPlaybackForbidden(err)) onTransferForbidden?.();
  }
};

// ── useSpotifyPlayer hook ─────────────────────────────────────────────────────
const useSpotifyPlayer = (onTransferForbidden) => {
  const {
    accessToken,
    setPlayer, setDeviceId, setIsActive,
    setCurrentTrack, setIsPlaying, setPosition, setDuration,
    registerPlayedTrack,
  } = usePlayerStore();

  useEffect(() => {
    if (!accessToken) return;

    const initPlayer = () => {
      if (usePlayerStore.getState().player) return;

      const player = new window.Spotify.Player({
        name: 'Arc-Stream',
        getOAuthToken: (cb) => cb(usePlayerStore.getState().accessToken),
        volume: 0.7,
      });

      player.addListener('ready', ({ device_id }) => {
        console.log('[Arc-Stream] Player ready — Device ID:', device_id);
        setDeviceId(device_id);
        void adoptCurrentPlayback(device_id, onTransferForbidden);
      });

      player.addListener('not_ready', ({ device_id }) => {
        console.warn('[Arc-Stream] Device offline:', device_id);
        setIsActive(false);
        if (usePlayerStore.getState().deviceId === device_id) setDeviceId(null);
      });

      player.addListener('initialization_error', ({ message }) =>
        console.error('[Arc-Stream] Web Playback SDK initialization_error:', message),
      );
      player.addListener('authentication_error', ({ message }) =>
        console.error('[Arc-Stream] Web Playback SDK authentication_error:', message),
      );
      player.addListener('account_error', ({ message }) =>
        console.error('[Arc-Stream] Account error (Premium required):', message),
      );

      player.addListener('player_state_changed', (state) => {
        if (!state) {
          setIsActive(false);
          return;
        }
        setIsActive(true);

        const { current_track } = state.track_window;

        setCurrentTrack(current_track);
        setIsPlaying(!state.paused);
        setPosition(state.position);
        setDuration(state.duration);
        registerPlayedTrack(current_track);
      });

      player.connect()
        .then((success) => {
          if (success) {
            console.log('[Arc-Stream] Connected to Spotify Web Playback SDK.');
          } else {
            console.error('[Arc-Stream] Spotify Web Playback SDK connection failed.');
          }
        })
        .catch((err) => {
          console.error('[Arc-Stream] Spotify Web Playback SDK connection error:', err);
        });

      setPlayer(player);
    };

    if (window.Spotify) {
      initPlayer();
    } else {
      window.onSpotifyWebPlaybackSDKReady = initPlayer;

      if (!document.getElementById('spotify-sdk')) {
        const script = document.createElement('script');
        script.id = 'spotify-sdk';
        script.src = 'https://sdk.scdn.co/spotify-player.js';
        script.async = true;
        document.body.appendChild(script);
      }
    }
  }, [accessToken, onTransferForbidden, registerPlayedTrack, setCurrentTrack, setDeviceId, setDuration, setIsActive, setIsPlaying, setPlayer, setPosition]);
};

// ── useAutoDJ hook ────────────────────────────────────────────────────────────
const useAutoDJ = (isAutoDJEnabled, onTrigger) => {
  const [remainingMs, setRemainingMs] = useState(null);

  const hasTriggeredForTrack = useRef(null);
  const onTriggerRef = useRef(onTrigger);

  useEffect(() => { onTriggerRef.current = onTrigger; }, [onTrigger]);

  useEffect(() => {
    if (!isAutoDJEnabled) return;

    const tick = () => {
      const st = usePlayerStore.getState();
      const trackId = st.currentTrack?.id;
      if (!trackId || !st.isPlaying || st.duration <= 0) return;

      const position = st.position + (Date.now() - st.positionUpdatedAt);
      const remaining = st.duration - position;
      setRemainingMs(remaining);

      if (remaining > AUTO_DJ_THRESHOLD_MS) return;
      if (st.upcomingQueue.length > 0) return;
      if (hasTriggeredForTrack.current === trackId) return;

      hasTriggeredForTrack.current = trackId;
      onTriggerRef.current();
    };

    const id = setInterval(tick, AUTO_DJ_TICK_MS);
    return () => clearInterval(id);
  }, [isAutoDJEnabled]);

  return isAutoDJEnabled ? remainingMs : null;
};

// ── Small UI pieces ───────────────────────────────────────────────────────────
const fmtTime = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

const Switch = ({ checked, onChange, label, hint }) => (
  <div style={s.switchRow}>
    <div>
      <div style={s.switchLabel}>{label}</div>
      {hint && <div style={s.switchHint}>{hint}</div>}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      style={s.switchTrack(checked)}
    >
      <motion.span
        layout
        transition={SPRING_SNAPPY}
        style={s.switchKnob}
      />
    </button>
  </div>
);

// Reusable scroll-triggered bento card with upward glide (y: 24 -> 0) and top-border highlight sweep.
const ScrollRevealCard = ({
  children,
  style,
  delay = 0,
  isLocked = false,
  cardIndex = 0,
  activationPulseKey = 0,
}) => (
  <motion.div
    initial="hidden"
    whileInView="visible"
    viewport={{ once: true, amount: 0.12 }}
    variants={scrollRevealVariants}
    custom={delay}
    className="arc-bento-card"
    style={{ ...s.panel, ...style }}
  >
    {/* Top-border highlight sweep on viewport enter */}
    <motion.span
      aria-hidden="true"
      variants={topBorderSweepVariants}
      custom={delay + 0.08}
      style={s.topBorderSweep}
    />
    {/* Secondary highlight sweep when clicking Activate */}
    {activationPulseKey > 0 && (
      <motion.span
        key={`act-sweep-${activationPulseKey}`}
        aria-hidden="true"
        variants={topBorderSweepVariants}
        initial="hidden"
        animate="visible"
        custom={cardIndex * 0.065}
        style={s.topBorderSweep}
      />
    )}
    <motion.div
      variants={deckCardVariants}
      animate={isLocked ? 'locked' : 'unlocked'}
      custom={cardIndex}
      style={s.cardInnerCol}
    >
      {children}
    </motion.div>
  </motion.div>
);

const NowPlaying = ({
  cardRef,
  useEmbedFallback,
  activeEmbedTrackId,
  onSelectTrack,
  onTogglePlayback,
  onOpenFocusMode,
  onPromptLoadingChange,
  isFocusOpen,
  isLocked,
  activationPulseKey,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const { currentTrack, isPlaying, player, deviceId } = usePlayerStore();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [msg, setMsg] = useState('');
  const [isQueueing, setIsQueueing] = useState(false);
  const [searchMode, setSearchMode] = useState('vibe');
  const [isPromptLoading, setIsPromptLoading] = useState(false);
  const [promptError, setPromptError] = useState('');
  const [vibeTargets, setVibeTargets] = useState(null);

  const albumArt = currentTrack?.album?.images?.[0]?.url;
  const trackName = currentTrack?.name ?? 'Nothing Playing';
  const artistName = currentTrack?.artists?.map((a) => a.name).join(', ') ?? '—';

  useEffect(() => {
    onPromptLoadingChange?.(isPromptLoading);
  }, [isPromptLoading, onPromptLoadingChange]);

  const submitSearch = async () => {
    if (!query.trim()) return;
    setMsg('Searching…');
    try {
      const res = await fetch(
        `${NODE_BASE}/api/dashboard/search-seeds?q=${encodeURIComponent(query.trim())}&access_token=${encodeURIComponent(usePlayerStore.getState().accessToken || '')}`,
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || body.detail || `Database search failed (${res.status})`);
      }
      setResults(body.tracks ?? []);
      setMsg(body.tracks?.length ? '' : 'No matching tracks in the project database.');
    } catch (err) {
      console.error('[Arc-Stream] Database track search failed:', err);
      setMsg(err.message);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!query.trim()) return;
    if (searchMode === 'search') {
      await submitSearch();
      return;
    }

    if (isPromptLoading) return;
    setPromptError('');
    setIsPromptLoading(true);
    try {
      const st = usePlayerStore.getState();
      const exclusions = [...new Set([
        ...st.sessionHistory,
        ...st.upcomingQueue.map((track) => track.track_id),
        ...st.queuedIds,
      ])];
      const data = await requestPromptDj({
        access_token: st.accessToken,
        session_id: st.sessionId,
        prompt: query.trim(),
        session_history: exclusions,
      });
      if (data.access_token) {
        usePlayerStore.getState().updateAccessToken(data.access_token, 3600);
      }

      const store = usePlayerStore.getState();
      const tracks = Array.isArray(data.tracks) ? data.tracks : [];
      store.setTargetEnergy(data.targets.target_energy);
      store.enqueueUpcoming(tracks);
      store.setUpNext(tracks);
      store.setUpNextStatus('ready');
      store.setUpNextError(null);
      store.setPredictedVector(tracks[tracks.length - 1]?.predicted_vector ?? null);
      setVibeTargets(data.targets);
      setResults([]);
      setQuery('');
      setMsg(`Queued ${tracks.length} ${data.mode === 'trajectory' ? 'vibe tracks' : 'track'} in Up Next and Spotify.`);
    } catch (err) {
      setPromptError(err.message || 'Prompt DJ could not generate tracks. Please try again.');
      setMsg('');
    } finally {
      setIsPromptLoading(false);
    }
  };

  const playTrack = async (track) => {
    if (isQueueing) return;
    setIsQueueing(true);
    try {
      if (useEmbedFallback) {
        onSelectTrack(track.track_id);
        setMsg(`Playing “${track.track_name}” with the Spotify Embed player.`);
        setResults([]);
        setQuery('');
        return;
      }
      const st = usePlayerStore.getState();
      if (!st.deviceId || !st.accessToken) {
        throw new Error('The Arc-Stream Spotify device is not ready. Please try again.');
      }
      const trackUri = `spotify:track:${track.track_id}`;
      await st.player?.activateElement?.();
      let playbackQueue;
      try {
        console.info('[Arc-Stream] API request: GET https://api.spotify.com/v1/me/player/queue');
        playbackQueue = await fetchPlaybackQueue(st.accessToken);
      } catch (err) {
        console.warn('[Arc-Stream] Could not inspect Spotify queue; using current player state:', err);
        if (!st.currentTrack) {
          console.info(
            '[Arc-Stream] API request: PUT https://api.spotify.com/v1/me/player/play?device_id=%s',
            st.deviceId,
          );
          await startPlayback(st.deviceId, st.accessToken, [trackUri]);
          setMsg(`Started “${track.track_name}”. Spotify queue status could not be read.`);
          setResults([]);
          setQuery('');
          return;
        }
        playbackQueue = { queue: [st.currentTrack] };
      }
      const queueWasEmpty = !playbackQueue.queue?.length;
      if (queueWasEmpty) {
        console.info(
          '[Arc-Stream] API request: PUT https://api.spotify.com/v1/me/player/play?device_id=%s',
          st.deviceId,
        );
        await startPlayback(st.deviceId, st.accessToken, [trackUri]);
      } else {
        console.info(
          '[Arc-Stream] API request: POST https://api.spotify.com/v1/me/player/queue?uri=%s&device_id=%s',
          encodeURIComponent(trackUri),
          st.deviceId,
        );
        await enqueueTrack(st.deviceId, st.accessToken, trackUri);
      }
      setMsg(queueWasEmpty
        ? `Started “${track.track_name}”.`
        : `Added “${track.track_name}” to the Spotify queue.`);
      setResults([]);
      setQuery('');
    } catch (err) {
      console.error('[Arc-Stream] Could not queue selected track:', err);
      setMsg(err.message);
      if (isPlaybackForbidden(err)) onSelectTrack(track.track_id);
    } finally {
      setIsQueueing(false);
    }
  };

  const handlePlayButton = async () => {
    const errMsg = await onTogglePlayback();
    if (errMsg) setMsg(errMsg);
  };

  const embeddedTrackId = activeEmbedTrackId || currentTrack?.id;

  return (
    <motion.div
      ref={cardRef}
      className="arc-bento-card"
      variants={deckCardVariants}
      animate={isLocked ? 'locked' : 'unlocked'}
      custom={0}
      style={s.card}
    >
      {/* Top-border illumination sweep on Activate */}
      {activationPulseKey > 0 && (
        <motion.span
          key={`np-sweep-${activationPulseKey}`}
          aria-hidden="true"
          variants={topBorderSweepVariants}
          initial="hidden"
          animate="visible"
          custom={0}
          style={s.topBorderSweep}
        />
      )}

      {/* Locked / Ready indicator pill when device is waiting for activation */}
      <AnimatePresence>
        {isLocked && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
            style={s.lockedBanner}
          >
            <span>🔒</span> Deck standing by — click <strong>⚡ Activate</strong> above to illuminate
          </motion.div>
        )}
      </AnimatePresence>

      {/* Album Artwork + Ambient Breathing Glow + Expand-to-Focus Button */}
      <div style={s.artWrapper}>
        <motion.div
          aria-hidden="true"
          variants={ambientGlowVariants}
          animate={isPlaying && !prefersReducedMotion ? 'playing' : 'paused'}
          style={s.ambientGlow}
        />

        {!isFocusOpen ? (
          <motion.div
            layoutId={prefersReducedMotion ? undefined : 'now-playing-artwork'}
            transition={SPRING_SHARED_ELEMENT}
            style={s.artBox}
          >
            {albumArt ? (
              <img src={albumArt} alt={trackName} style={s.art} />
            ) : (
              <div style={s.artPlaceholder}>♪</div>
            )}
            <motion.button
              type="button"
              whileHover={{ scale: 1.08 }}
              whileTap={{ scale: 0.92 }}
              transition={SPRING_SNAPPY}
              onClick={onOpenFocusMode}
              style={s.expandBtn}
              title="Open Focus Mode"
              aria-label="Open full-screen Focus Mode"
            >
              ⤢
            </motion.button>
          </motion.div>
        ) : (
          <div style={s.artSpacer} aria-hidden="true" />
        )}
      </div>

      <div style={s.meta}>
        <AnimatePresence mode="wait">
          <motion.div
            key={currentTrack?.id || 'empty-track'}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
          >
            <p style={s.track}>{trackName}</p>
            <p style={s.artist}>{artistName}</p>
          </motion.div>
        </AnimatePresence>
      </div>

      <div style={s.controls}>
        <motion.button
          type="button"
          whileHover={{ scale: 1.12, color: '#ffffff' }}
          whileTap={{ scale: 0.9 }}
          transition={SPRING_SNAPPY}
          style={s.btn}
          onClick={() => player?.previousTrack()}
          aria-label="Previous track"
        >
          ⏮
        </motion.button>
        <motion.button
          type="button"
          whileHover={{ scale: 1.07 }}
          whileTap={{ scale: 0.92 }}
          transition={SPRING_SNAPPY}
          style={s.playBtn}
          onClick={handlePlayButton}
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? '⏸' : '▶'}
        </motion.button>
        <motion.button
          type="button"
          whileHover={{ scale: 1.12, color: '#ffffff' }}
          whileTap={{ scale: 0.9 }}
          transition={SPRING_SNAPPY}
          style={s.btn}
          onClick={() => player?.nextTrack()}
          aria-label="Next track"
        >
          ⏭
        </motion.button>
      </div>

      {useEmbedFallback && embeddedTrackId && (
        <iframe
          title={`Spotify player for ${trackName}`}
          src={`https://open.spotify.com/embed/track/${encodeURIComponent(embeddedTrackId)}?utm_source=generator&theme=0`}
          width="100%"
          height="152"
          style={{ border: 0, borderRadius: 12, marginTop: 12 }}
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          loading="lazy"
        />
      )}

      {msg && <p style={{ width: '100%', fontSize: 12, color: '#9aa89a', margin: '4px 0 0', textAlign: 'left' }}>{msg}</p>}

      {deviceId && (
        <div style={{ width: '100%', marginTop: 8 }}>
          {/* Elastic Segmented Control: Vibe / Search */}
          <div style={s.segmentedRow}>
            <div style={s.segmentedTrack} role="group" aria-label="Queue input mode">
              {['vibe', 'search'].map((mode) => {
                const active = searchMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setSearchMode(mode);
                      setResults([]);
                      setMsg('');
                      setPromptError('');
                    }}
                    aria-pressed={active}
                    style={s.segmentedBtn(active)}
                  >
                    {active && (
                      <motion.span
                        layoutId="vibe-search-pill"
                        transition={SPRING_ELASTIC}
                        style={s.segmentedActiveBg}
                        aria-hidden="true"
                      />
                    )}
                    <span style={s.segmentedLabel}>
                      {mode === 'vibe' ? 'Vibe' : 'Search'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Crossfading Input + Glowing Border-Beam Generate Button */}
          <form onSubmit={submit} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={s.inputShell}>
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={searchMode}
                  variants={segmentedContentVariants}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  style={{ width: '100%' }}
                >
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    disabled={isPromptLoading}
                    placeholder={searchMode === 'vibe'
                      ? 'Describe a vibe… e.g. rainy 2am drive'
                      : 'Search a song to add to the queue…'}
                    style={s.modeInput}
                  />
                </motion.div>
              </AnimatePresence>
            </div>

            <div className={`arc-beam-wrap${isPromptLoading ? ' is-loading' : ''}`}>
              <motion.button
                type="submit"
                whileHover={!isPromptLoading && query.trim() ? { scale: 1.03 } : undefined}
                whileTap={!isPromptLoading && query.trim() ? { scale: 0.96 } : undefined}
                transition={SPRING_SNAPPY}
                disabled={isPromptLoading || !query.trim()}
                className="arc-beam-inner"
                style={{
                  ...s.generateBtn,
                  opacity: isPromptLoading || !query.trim() ? 0.65 : 1,
                }}
              >
                {isPromptLoading && <span className="prompt-spinner" aria-hidden="true" />}
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={isPromptLoading ? 'loading' : searchMode}
                    variants={segmentedContentVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                  >
                    {isPromptLoading ? 'Reading vibe…' : searchMode === 'vibe' ? 'Generate' : 'Search'}
                  </motion.span>
                </AnimatePresence>
              </motion.button>
            </div>
          </form>

          {promptError && searchMode === 'vibe' && (
            <p role="alert" style={{ ...s.status('error'), marginTop: 8 }}>{promptError}</p>
          )}

          <AnimatePresence>
            {vibeTargets && searchMode === 'vibe' && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
                style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 9 }}
              >
                <span style={s.vibeChip}>{vibeTargets.summary}</span>
                <span style={s.vibeChip}>Energy {vibeTargets.target_energy.toFixed(2)}</span>
                <span style={s.vibeChip}>Valence {vibeTargets.target_valence.toFixed(2)}</span>
                <span style={s.vibeChip}>
                  Tempo {Math.round(vibeTargets.tempo_min)}–{Math.round(vibeTargets.tempo_max)} BPM
                </span>
              </motion.div>
            )}
          </AnimatePresence>

          {searchMode === 'search' && results.map((t, idx) => (
            <motion.button
              key={t.track_id}
              type="button"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: Math.min(idx * 0.035, 0.25), ease: EASE_OUT_EXPO }}
              whileHover={{ scale: 1.01, borderColor: 'rgba(29, 185, 84, 0.5)' }}
              onClick={() => playTrack(t)}
              disabled={isQueueing}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                marginTop: 6,
                padding: '7px 11px',
                background: '#161b16',
                border: '1px solid #222d22',
                borderRadius: 9,
                color: '#f3f7f3',
                cursor: isQueueing ? 'wait' : 'pointer',
                fontSize: 13,
              }}
            >
              {t.track_name} <span style={{ color: '#8f9f8f' }}>· {t.artist_name}</span>
            </motion.button>
          ))}
        </div>
      )}
    </motion.div>
  );
};

const CURVES = [
  { id: 'linear', label: 'Linear' },
  { id: 'arc', label: 'Arc' },
  { id: 'wave', label: 'Wave' },
];

// Inline Trajectory Planner View (integrates smoothly with navbar sliding pill & directional transitions)
const PlannerView = ({ onClose, generatedTracks, onOpenGenerator, onOpenLlmStudio }) => {
  const [startEnergy, setStartEnergy] = useState(0.3);
  const [targetEnergy, setTargetEnergy] = useState(0.8);
  const [trackCount, setTrackCount] = useState(10);
  const [curveType, setCurveType] = useState('arc');

  const sliders = [
    ['Start energy', startEnergy, setStartEnergy, 0, 1, 0.01, (v) => v.toFixed(2)],
    ['Target energy', targetEnergy, setTargetEnergy, 0, 1, 0.01, (v) => v.toFixed(2)],
    ['Tracks', trackCount, setTrackCount, 5, 30, 1, (v) => v],
  ];

  return (
    <div style={s.viewWrap}>
      <div className="arc-bento-card" style={s.plannerCard}>
        <div style={s.drawerHead}>
          <div>
            <span style={s.sectionLabel}>TRAJECTORY PLANNER</span>
            <p style={s.viewSub}>Sculpt a custom energy arc and inspect generated track alignment.</p>
          </div>
          <button type="button" style={s.ghostBtn} onClick={onClose}>Back to Deck</button>
        </div>

        <TrajectoryGraph
          startEnergy={startEnergy}
          targetEnergy={targetEnergy}
          trackCount={trackCount}
          curveType={curveType}
          generatedTracks={generatedTracks}
        />

        <div style={s.curveRow}>
          <div style={s.segmentedTrack}>
            {CURVES.map((c) => {
              const active = curveType === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCurveType(c.id)}
                  style={s.segmentedBtn(active)}
                >
                  {active && (
                    <motion.span
                      layoutId="planner-curve-pill"
                      transition={SPRING_ELASTIC}
                      style={s.segmentedActiveBg}
                      aria-hidden="true"
                    />
                  )}
                  <span style={s.segmentedLabel}>{c.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div style={s.plannerSliders}>
          {sliders.map(([label, value, setter, min, max, step, fmt]) => (
            <div key={label} style={s.energyWrap}>
              <div style={s.energyHeader}>
                <span style={s.energyLabel}>{label.toUpperCase()}</span>
                <span style={s.energyValue}>{fmt(value)}</span>
              </div>
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                onChange={(e) => setter(parseFloat(e.target.value))}
                style={s.slider}
              />
            </div>
          ))}
        </div>

        <div style={s.plannerActions}>
          <motion.button
            type="button"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            transition={SPRING_SNAPPY}
            style={{
              ...s.queueBtn,
              borderColor: '#1DB954',
              color: '#22e568',
              backgroundColor: 'rgba(29, 185, 84, 0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              flex: 1,
            }}
            onClick={onOpenLlmStudio}
          >
            <span>✨</span> Ask LLM Prompt DJ Model
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            transition={SPRING_SNAPPY}
            style={{ ...s.queueBtn, flex: 1 }}
            onClick={() => onOpenGenerator({ startEnergy, targetEnergy, trackCount, curveType })}
          >
            Open manual curve generator
          </motion.button>
        </div>
      </div>
    </div>
  );
};

// ════════════════════════════════════════════════════════════════════════════
// DASHBOARD PAGE
// ════════════════════════════════════════════════════════════════════════════
const DashboardPage = () => {
  const prefersReducedMotion = useReducedMotion();
  const {
    deviceId, isActive, accessToken, expiresAt, setIsActive,
    updateAccessToken, clearTokens,
    targetEnergy, setTargetEnergy,
    currentTrack, isPlaying, player, currentVector, predictedVector,
    upcomingQueue, sessionHistory, trackMeta, setCurrentVector,
  } = usePlayerStore();

  const [isAutoDJEnabled, setIsAutoDJEnabled] = useState(false);
  const [queueStatus, setQueueStatus] = useState({ kind: 'idle', msg: '' });
  const [activeView, setActiveView] = useState('deck'); // 'deck' | 'prompt' | 'planner'
  const [viewDirection, setViewDirection] = useState(1);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [generatorPreset, setGeneratorPreset] = useState(null);
  const [generatedTracks, setGeneratedTracks] = useState([]);
  const [useEmbedFallback, setUseEmbedFallback] = useState(false);
  const [activeEmbedTrackId, setActiveEmbedTrackId] = useState(null);
  const [isFocusModeOpen, setIsFocusModeOpen] = useState(false);
  const [isGeneratingVibe, setIsGeneratingVibe] = useState(false);
  const [isNavCondensed, setIsNavCondensed] = useState(false);
  const [activationPulseKey, setActivationPulseKey] = useState(0);

  const queueInFlightRef = useRef(false);
  const nowPlayingCardRef = useRef(null);
  const prevIsActiveRef = useRef(isActive);

  useSpotifyPlayer(setUseEmbedFallback);

  // Trigger radial illumination wave whenever device transitions to active
  useEffect(() => {
    if (!prevIsActiveRef.current && isActive) {
      setActivationPulseKey((k) => k + 1);
    }
    prevIsActiveRef.current = isActive;
  }, [isActive]);

  // IntersectionObserver on main Now Playing card -> drives Sticky Condensing Navbar + Mini-Player
  useEffect(() => {
    const node = nowPlayingCardRef.current;
    if (activeView !== 'deck' || !node || typeof IntersectionObserver === 'undefined') {
      return undefined;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsNavCondensed(!entry.isIntersecting && entry.boundingClientRect.top < 80);
      },
      { threshold: 0.08, rootMargin: '-64px 0px 0px 0px' },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [activeView]);

  // Silent token refresh
  useEffect(() => {
    if (!expiresAt) return;
    const delay = expiresAt - Date.now() - 60_000;
    if (delay <= 0) return;

    const timer = setTimeout(async () => {
      try {
        const { access_token, expires_in } = await refreshAccessToken();
        updateAccessToken(access_token, expires_in);
        console.log('[Arc-Stream] Access token silently refreshed.');
      } catch (err) {
        console.error('[Arc-Stream] Silent refresh failed — session likely expired:', err);
        clearTokens();
      }
    }, delay);

    return () => clearTimeout(timer);
  }, [expiresAt, clearTokens, updateAccessToken]);

  // Resolve the playing track's 7D vector for the radar chart
  const currentTrackId = currentTrack?.id;
  useEffect(() => {
    if (!currentTrackId) return;
    let cancelled = false;
    fetchTrackVectors([currentTrackId])
      .then((map) => { if (!cancelled) setCurrentVector(map[currentTrackId] ?? null); })
      .catch((err) => {
        console.error('[Arc-Stream] Vector lookup failed:', err);
        if (!cancelled) setCurrentVector(null);
      });
    return () => { cancelled = true; };
  }, [currentTrackId, setCurrentVector]);

  // Directional view switching helper for the navbar sliding pill
  const switchView = useCallback((nextView) => {
    setActiveView((current) => {
      if (current === nextView) return current;
      const prevIdx = NAV_TABS.findIndex((t) => t.id === current);
      const nextIdx = NAV_TABS.findIndex((t) => t.id === nextView);
      setViewDirection(nextIdx >= prevIdx ? 1 : -1);
      return nextView;
    });
  }, []);

  // Shared Spotify Play/Pause toggle (used by Now Playing, Sticky Mini-Player, and Focus Mode)
  const handleTogglePlayback = useCallback(async () => {
    try {
      const st = usePlayerStore.getState();
      await st.player?.activateElement?.();
      if (!st.isPlaying && st.currentTrack?.id && st.deviceId) {
        console.info(
          '[Arc-Stream] API request: PUT https://api.spotify.com/v1/me/player/play?device_id=%s',
          st.deviceId,
        );
        await startPlayback(st.deviceId, st.accessToken, [`spotify:track:${st.currentTrack.id}`]);
        return null;
      }
      console.info(
        '[Arc-Stream] Playback button: Spotify Web Playback SDK Player#togglePlay() (SDK command; no direct REST endpoint).',
      );
      await st.player?.togglePlay();
      return null;
    } catch (err) {
      console.error('[Arc-Stream] Playback toggle failed:', err);
      return err.message;
    }
  }, []);

  // ── Queue the next AI-predicted track ───────────────────────────────────────
  const handleQueueNextTrack = async () => {
    if (queueInFlightRef.current) return;
    queueInFlightRef.current = true;
    setQueueStatus({ kind: 'loading', msg: 'Asking the LSTM for the next track…' });

    try {
      const st = usePlayerStore.getState();

      const contextIds = st.sessionHistory.slice(-SEQ_LEN);
      if (contextIds.length === 0) {
        throw new Error('Play a track first — the LSTM needs at least one track of context.');
      }

      const vecMap = await fetchTrackVectors(contextIds);
      const zSeq = contextIds.map((id) => vecMap[id]).filter(Boolean);
      if (zSeq.length === 0) {
        throw new Error('None of the recent tracks exist in the catalogue.');
      }
      while (zSeq.length < MIN_SEQ_LEN) zSeq.unshift(zSeq[0]);

      const exclusions = [...new Set([...st.sessionHistory, ...st.upcomingQueue.map((t) => t.track_id)])];

      const { tracks } = await requestBuffer({
        session_id: st.sessionId,
        access_token: usePlayerStore.getState().accessToken,
        target_energy: st.targetEnergy,
        session_history: exclusions,
        current_z_sequence: zSeq,
      });

      const store = usePlayerStore.getState();
      store.enqueueUpcoming(tracks);
      store.setCurrentZSequence(zSeq);
      store.setPredictedVector(tracks[tracks.length - 1]?.predicted_vector ?? null);

      setQueueStatus({ kind: 'ok', msg: `Queued “${tracks[0]?.track_name ?? 'track'}”` });
    } catch (err) {
      console.error('[Arc-Stream] Queue next failed:', err);
      setQueueStatus({ kind: 'error', msg: err.message });
    } finally {
      queueInFlightRef.current = false;
    }
  };

  const remainingMs = useAutoDJ(isAutoDJEnabled, handleQueueNextTrack);

  const handleActivate = async () => {
    try {
      await usePlayerStore.getState().player?.activateElement?.();
      await transferPlayback(deviceId, accessToken, false);
      prevIsActiveRef.current = true;
      setIsActive(true);
      setActivationPulseKey((k) => k + 1);
      setQueueStatus({
        kind: 'ok',
        msg: 'Device activated. Search for a track or generate a playlist to start playback.',
      });
    } catch (err) {
      console.error('[Arc-Stream] Playback transfer failed:', err);
      if (isPlaybackForbidden(err)) {
        setUseEmbedFallback(true);
        setActiveEmbedTrackId(currentTrack?.id ?? null);
      }
      setQueueStatus({ kind: 'error', msg: err.message });
    }
  };

  const playGenerated = async (tracks) => {
    const uris = (tracks ?? []).map((t) => t.track_id).filter(Boolean).map((id) => `spotify:track:${id}`);
    if (!uris.length || !deviceId) return;
    try {
      await usePlayerStore.getState().player?.activateElement?.();
      await startPlayback(deviceId, usePlayerStore.getState().accessToken, uris);
    } catch (err) {
      console.error('[Arc-Stream] Start playback failed:', err);
      if (isPlaybackForbidden(err)) {
        setUseEmbedFallback(true);
        setActiveEmbedTrackId(tracks?.[0]?.track_id ?? null);
      }
      setQueueStatus({ kind: 'error', msg: err.message });
    }
  };

  const playGeneratedTrack = (trackId) => {
    console.info(
      '[Arc-Stream] Generated-track Play button: loading Spotify Embed https://open.spotify.com/embed/track/%s',
      trackId,
    );
    setActiveEmbedTrackId(trackId);
    setUseEmbedFallback(true);
  };

  const handleLogout = async () => {
    await logoutRequest();
    clearTokens();
    window.location.replace('/');
  };

  const historyTracks = sessionHistory
    .slice().reverse().slice(0, 50)
    .map((id) => ({ id, name: id, artists: '', ...trackMeta[id] }));

  const loading = queueStatus.kind === 'loading';
  const isLocked = Boolean(deviceId && !isActive);
  const showMiniPlayer = activeView === 'deck' && isNavCondensed;
  const energyTheme = getEnergyTheme(targetEnergy);
  const albumArt = currentTrack?.album?.images?.[0]?.url;
  const trackName = currentTrack?.name ?? 'Nothing Playing';
  const artistName = currentTrack?.artists?.map((a) => a.name).join(', ') ?? '—';

  return (
    <LayoutGroup>
      <div style={s.page}>
        {/* Radial Illumination Wave when clicking "⚡ Activate" */}
        <AnimatePresence>
          {activationPulseKey > 0 && !prefersReducedMotion && (
            <motion.div
              key={`radial-reveal-${activationPulseKey}`}
              aria-hidden="true"
              variants={activationRadialVariants}
              initial="initial"
              animate="animate"
              style={s.activationRadialOverlay}
            />
          )}
        </AnimatePresence>

        {/* 1 ─ Sticky Condensing Navbar + Sliding View Pill + Mini-Player */}
        <header style={s.header(showMiniPlayer)}>
          <div style={s.headerLeft}>
            <button
              type="button"
              onClick={() => switchView('deck')}
              style={s.logoBtn}
              aria-label="Arc-Stream home"
            >
              ARC-STREAM
            </button>

            {/* Mini Now Playing Pill slides in when scrolled past main Now Playing card */}
            <AnimatePresence>
              {showMiniPlayer && (
                <motion.div
                  variants={miniPlayerVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  style={s.miniPlayer}
                >
                  <button
                    type="button"
                    onClick={() => setIsFocusModeOpen(true)}
                    style={s.miniArtBtn}
                    title="Open Focus Mode"
                    aria-label="Open Focus Mode"
                  >
                    {albumArt ? (
                      <img src={albumArt} alt="" style={s.miniArtImg} />
                    ) : (
                      <span style={s.miniArtFallback}>♪</span>
                    )}
                  </button>
                  <div style={s.miniMeta} title={`${trackName} — ${artistName}`}>
                    <span style={s.miniTrack}>{trackName}</span>
                    <span style={s.miniArtist}>{artistName}</span>
                  </div>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.88 }}
                    transition={SPRING_SNAPPY}
                    onClick={() => void handleTogglePlayback()}
                    style={s.miniPlayBtn}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? '⏸' : '▶'}
                  </motion.button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div style={s.statusPill(isActive)}>
            <span style={s.statusDotWrap}>
              {isActive && <span className="arc-status-ring" style={s.statusDotRing} aria-hidden="true" />}
              <span style={s.statusDot(isActive)} />
            </span>
            <span style={s.statusText}>
              {isActive ? 'LIVE · Arc-Stream device active'
                : deviceId ? 'READY · transfer playback to start'
                : 'CONNECTING · initialising Web Playback SDK'}
            </span>
            {deviceId && !isActive && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.94 }}
                transition={SPRING_SNAPPY}
                style={s.activateBtn}
                onClick={handleActivate}
              >
                ⚡ Activate
              </motion.button>
            )}
          </div>

          <div style={s.headerRight}>
            {/* Spring-animated Sliding Pill Navigation */}
            <nav style={s.navPillRail} aria-label="Dashboard views">
              {NAV_TABS.map((tab) => {
                const isSelected = activeView === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => switchView(tab.id)}
                    title={tab.title}
                    aria-current={isSelected ? 'page' : undefined}
                    style={s.navTabBtn(isSelected, tab.id === 'prompt')}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="navbar-active-pill"
                        transition={SPRING_ELASTIC}
                        style={s.navActivePillBg}
                        aria-hidden="true"
                      />
                    )}
                    <span style={s.navTabLabel}>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            <button type="button" style={s.ghostBtn} onClick={handleLogout}>Log out</button>
          </div>
        </header>

        {/* Directional Fade-Slide View Switcher */}
        <AnimatePresence mode="wait" custom={viewDirection}>
          {activeView === 'deck' && (
            <motion.main
              key="view-deck"
              custom={viewDirection}
              variants={directionalViewVariants}
              initial="enter"
              animate="center"
              exit="exit"
              style={s.grid}
            >
              {/* 2 ─ Left/main pane: Now Playing + Scroll-Revealed Target Energy & Auto-DJ */}
              <div style={s.col}>
                <NowPlaying
                  cardRef={nowPlayingCardRef}
                  useEmbedFallback={useEmbedFallback}
                  activeEmbedTrackId={activeEmbedTrackId}
                  onSelectTrack={playGeneratedTrack}
                  onTogglePlayback={handleTogglePlayback}
                  onOpenFocusMode={() => setIsFocusModeOpen(true)}
                  onPromptLoadingChange={setIsGeneratingVibe}
                  isFocusOpen={isFocusModeOpen}
                  isLocked={isLocked}
                  activationPulseKey={activationPulseKey}
                />

                {/* Viewport Reveal Card: TARGET ENERGY + Auto-DJ Continuous Mode */}
                <ScrollRevealCard
                  delay={0.05}
                  isLocked={isLocked}
                  cardIndex={3}
                  activationPulseKey={activationPulseKey}
                >
                  <div style={s.energyWrap}>
                    <div style={s.energyHeader}>
                      <span style={s.energyLabel}>TARGET ENERGY</span>
                      <div style={s.energyReadoutGroup}>
                        <span
                          style={{
                            ...s.energyTierChip,
                            color: energyTheme.color,
                            borderColor: energyTheme.glow,
                            backgroundColor: energyTheme.softBg,
                          }}
                        >
                          {energyTheme.tier.toUpperCase()}
                        </span>
                        <span style={{ ...s.energyValue, color: energyTheme.color }}>
                          {targetEnergy.toFixed(2)}
                        </span>
                      </div>
                    </div>

                    {/* Dynamic Color-Temperature & Glow Energy Slider */}
                    <div
                      style={{
                        ...s.energySliderBox,
                        '--energy-color': energyTheme.color,
                        '--energy-glow': energyTheme.glow,
                        '--energy-glow-radius': `${energyTheme.glowRadius}px`,
                      }}
                    >
                      <div style={s.energyTrackBase} aria-hidden="true">
                        <div
                          style={{
                            ...s.energyTrackGlow,
                            backgroundColor: energyTheme.color,
                            opacity: 0.25 + targetEnergy * 0.55,
                            transform: `scaleX(${Math.max(0.02, targetEnergy)})`,
                          }}
                        />
                        <div
                          style={{
                            ...s.energyTrackFill,
                            backgroundColor: energyTheme.color,
                            transform: `scaleX(${Math.max(0.01, targetEnergy)})`,
                          }}
                        />
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={targetEnergy}
                        aria-label="Target Energy"
                        onChange={(e) => setTargetEnergy(parseFloat(e.target.value))}
                        className="arc-energy-range"
                      />
                    </div>

                    <div style={s.sliderTicks}>
                      {['Chill', 'Mid', 'Hype'].map((tier) => (
                        <span
                          key={tier}
                          style={{
                            color: energyTheme.tier === tier ? energyTheme.color : '#768676',
                            fontWeight: energyTheme.tier === tier ? 700 : 500,
                            transition: 'color 180ms ease',
                          }}
                        >
                          {tier}
                        </span>
                      ))}
                    </div>
                  </div>

                  <Switch
                    checked={isAutoDJEnabled}
                    onChange={setIsAutoDJEnabled}
                    label="Auto-DJ Continuous Mode"
                    hint={remainingMs !== null
                      ? `Queues at 0:25 if the AI queue is empty — ${fmtTime(remainingMs)} left`
                      : 'Queues the next track when ≤ 25 s remain and the AI queue is empty'}
                  />

                  <motion.button
                    type="button"
                    whileHover={(!isActive && !currentTrack) || loading ? undefined : { scale: 1.015 }}
                    whileTap={(!isActive && !currentTrack) || loading ? undefined : { scale: 0.98 }}
                    transition={SPRING_SNAPPY}
                    style={{ ...s.queueBtn, opacity: (!isActive && !currentTrack) || loading ? 0.5 : 1 }}
                    onClick={handleQueueNextTrack}
                    disabled={(!isActive && !currentTrack) || loading}
                  >
                    {loading ? 'Predicting…' : 'Queue next track now'}
                  </motion.button>

                  {queueStatus.msg && <p style={s.status(queueStatus.kind)}>{queueStatus.msg}</p>}
                </ScrollRevealCard>
              </div>

              {/* 3 ─ Center pane: 7D Acoustic Vector Radar */}
              <ScrollRevealCard
                delay={0.04}
                isLocked={isLocked}
                cardIndex={1}
                activationPulseKey={activationPulseKey}
              >
                <span style={s.sectionLabel}>ACOUSTIC VECTOR · 7D</span>
                <VectorRadarChart currentTrackVector={currentVector} predictedVector={predictedVector} />
              </ScrollRevealCard>

              {/* 4 ─ Right pane: Animated Queue & History Tray */}
              <ScrollRevealCard
                delay={0.08}
                isLocked={isLocked}
                cardIndex={2}
                activationPulseKey={activationPulseKey}
              >
                <QueueTray
                  sessionHistory={historyTracks}
                  upcomingQueue={upcomingQueue}
                  currentEnergy={currentVector?.[1]}
                  currentTrackId={currentTrackId}
                  isLoadingQueue={isGeneratingVibe || loading}
                />
              </ScrollRevealCard>
            </motion.main>
          )}

          {activeView === 'prompt' && (
            <motion.section
              key="view-prompt"
              custom={viewDirection}
              variants={directionalViewVariants}
              initial="enter"
              animate="center"
              exit="exit"
              style={s.viewWrap}
            >
              <LlmPromptGenerator
                inline
                onClose={() => switchView('deck')}
                onPlayTrack={playGeneratedTrack}
                onPlayPlaylist={playGenerated}
                onTransferToPlanner={({ tracks }) => {
                  if (tracks) setGeneratedTracks(tracks);
                  switchView('planner');
                }}
              />
            </motion.section>
          )}

          {activeView === 'planner' && (
            <motion.section
              key="view-planner"
              custom={viewDirection}
              variants={directionalViewVariants}
              initial="enter"
              animate="center"
              exit="exit"
              style={{ width: '100%' }}
            >
              <PlannerView
                onClose={() => switchView('deck')}
                generatedTracks={generatedTracks}
                onOpenGenerator={(preset) => {
                  if (preset && typeof preset === 'object') setGeneratorPreset(preset);
                  setGeneratorOpen(true);
                }}
                onOpenLlmStudio={() => switchView('prompt')}
              />
            </motion.section>
          )}
        </AnimatePresence>

        {/* Manual Curve Playlist Generator Modal */}
        {generatorOpen && (
          <PlaylistGenerator
            accessToken={accessToken}
            initialPreset={generatorPreset}
            onClose={() => setGeneratorOpen(false)}
            onPlayTrack={playGeneratedTrack}
            onPlayPlaylist={playGenerated}
            onGenerated={(tracks) => setGeneratedTracks(tracks ?? [])}
            onOpenLlmStudio={() => {
              setGeneratorOpen(false);
              switchView('prompt');
            }}
          />
        )}

        {/* Hidden Full-Screen Focus Mode Overlay (shared-element album art transition) */}
        <AnimatePresence>
          {isFocusModeOpen && (
            <FocusModeOverlay
              albumArt={albumArt}
              trackName={trackName}
              artistName={artistName}
              isPlaying={isPlaying}
              isActive={isActive}
              onClose={() => setIsFocusModeOpen(false)}
              onPrev={() => player?.previousTrack()}
              onTogglePlay={() => void handleTogglePlayback()}
              onNext={() => player?.nextTrack()}
            />
          )}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  );
};

// ════════════════════════════════════════════════════════════════════════════
// STYLES (Dark #0a0d0a / #121612 surfaces + Emerald accents + Bento Grid)
// ════════════════════════════════════════════════════════════════════════════
const GREEN = '#1DB954';
const GREEN_BRIGHT = '#22e568';
const WHITE = '#f3f7f3';
const MUTED = '#8f9f8f';
const BG = '#0a0d0a';
const CARD = '#121612';
const LINE = '#1f291f';

const s = {
  page: {
    minHeight: '100vh',
    backgroundColor: BG,
    color: WHITE,
    display: 'flex',
    flexDirection: 'column',
    position: 'relative',
  },
  activationRadialOverlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 60,
    pointerEvents: 'none',
    background:
      'radial-gradient(circle at 50% 0%, rgba(34, 229, 104, 0.34) 0%, rgba(29, 185, 84, 0.14) 36%, transparent 72%)',
  },
  header: (condensed) => ({
    position: 'sticky',
    top: 0,
    zIndex: 45,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
    padding: condensed ? '10px 22px' : '15px 24px',
    backgroundColor: condensed ? 'rgba(10, 13, 10, 0.82)' : 'rgba(10, 13, 10, 0.96)',
    backdropFilter: condensed ? 'blur(16px)' : 'blur(6px)',
    borderBottom: `1px solid ${condensed ? 'rgba(29, 185, 84, 0.22)' : LINE}`,
    transition: 'padding 220ms cubic-bezier(0.22, 1, 0.36, 1), background-color 220ms ease, border-color 220ms ease',
  }),
  headerLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: 14,
    minWidth: 0,
  },
  logoBtn: {
    background: 'none',
    border: 'none',
    padding: 0,
    fontSize: 13,
    fontWeight: 800,
    letterSpacing: '5px',
    color: GREEN_BRIGHT,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  miniPlayer: {
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    padding: '4px 8px 4px 5px',
    borderRadius: 999,
    backgroundColor: 'rgba(18, 24, 18, 0.92)',
    border: '1px solid rgba(29, 185, 84, 0.32)',
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
    maxWidth: 260,
  },
  miniArtBtn: {
    width: 28,
    height: 28,
    borderRadius: '50%',
    padding: 0,
    border: '1px solid rgba(255, 255, 255, 0.14)',
    overflow: 'hidden',
    backgroundColor: '#192219',
    cursor: 'pointer',
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniArtImg: {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    display: 'block',
  },
  miniArtFallback: {
    fontSize: 12,
    color: GREEN_BRIGHT,
  },
  miniMeta: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    textAlign: 'left',
  },
  miniTrack: {
    fontSize: 11,
    fontWeight: 700,
    color: WHITE,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: 145,
    lineHeight: 1.2,
  },
  miniArtist: {
    fontSize: 9.5,
    color: MUTED,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: 145,
    lineHeight: 1.2,
  },
  miniPlayBtn: {
    width: 26,
    height: 26,
    borderRadius: '50%',
    border: 'none',
    backgroundColor: GREEN,
    color: '#050805',
    fontSize: 11,
    fontWeight: 800,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
  },
  headerRight: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  navPillRail: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    padding: 3,
    borderRadius: 999,
    backgroundColor: '#121612',
    border: `1px solid ${LINE}`,
  },
  navTabBtn: (active, isPrompt) => ({
    position: 'relative',
    background: 'none',
    border: 'none',
    color: active ? '#060906' : isPrompt ? GREEN_BRIGHT : MUTED,
    fontSize: 11,
    fontWeight: 800,
    letterSpacing: '0.4px',
    padding: '6px 13px',
    borderRadius: 999,
    cursor: 'pointer',
    transition: 'color 180ms ease',
    whiteSpace: 'nowrap',
  }),
  navActivePillBg: {
    position: 'absolute',
    inset: 0,
    borderRadius: 999,
    background: 'linear-gradient(135deg, #22e568 0%, #1DB954 100%)',
    boxShadow: '0 0 14px rgba(29, 185, 84, 0.35)',
    zIndex: 0,
  },
  navTabLabel: {
    position: 'relative',
    zIndex: 1,
  },
  ghostBtn: {
    background: 'none',
    border: `1px solid #263326`,
    color: MUTED,
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: '1px',
    padding: '6px 14px',
    borderRadius: 20,
    cursor: 'pointer',
  },
  statusPill: (active) => ({
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '6px 14px',
    background: CARD,
    borderRadius: 20,
    border: `1px solid ${active ? 'rgba(29,185,84,0.48)' : LINE}`,
  }),
  statusText: { fontSize: 11, fontWeight: 700, letterSpacing: '1px', color: MUTED },
  statusDotWrap: {
    position: 'relative',
    width: 8,
    height: 8,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  statusDotRing: {
    position: 'absolute',
    inset: -2,
    borderRadius: '50%',
    border: `1.5px solid ${GREEN_BRIGHT}`,
  },
  statusDot: (active) => ({
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: active ? GREEN_BRIGHT : '#4c594c',
    boxShadow: active ? `0 0 10px ${GREEN_BRIGHT}` : 'none',
    transition: 'background-color 0.35s ease',
  }),
  activateBtn: {
    backgroundColor: GREEN_BRIGHT,
    color: '#050805',
    border: 'none',
    padding: '5px 14px',
    borderRadius: 50,
    fontSize: 11,
    fontWeight: 800,
    letterSpacing: '0.8px',
    cursor: 'pointer',
    boxShadow: '0 0 16px rgba(34, 229, 104, 0.4)',
  },

  // Bento Grid
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
    gap: 20,
    alignItems: 'start',
    padding: 24,
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: 1380,
    margin: '0 auto',
  },
  col: { display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 },
  panel: {
    background: CARD,
    border: `1px solid ${LINE}`,
    borderRadius: 18,
    padding: 24,
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    minWidth: 0,
    position: 'relative',
    overflow: 'hidden',
  },
  cardInnerCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: 18,
    width: '100%',
  },
  topBorderSweep: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 2,
    background: 'linear-gradient(90deg, transparent 0%, #22e568 50%, #00F0FF 78%, transparent 100%)',
    pointerEvents: 'none',
    transformOrigin: 'center',
  },
  sectionLabel: { fontSize: 10, fontWeight: 700, letterSpacing: '3px', color: MUTED, textAlign: 'left' },

  card: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 18,
    padding: '26px 28px',
    background: CARD,
    borderRadius: 18,
    border: `1px solid ${LINE}`,
    boxSizing: 'border-box',
    position: 'relative',
    overflow: 'hidden',
  },
  lockedBanner: {
    width: '100%',
    fontSize: 11,
    color: '#a8b8a8',
    backgroundColor: 'rgba(29, 185, 84, 0.08)',
    border: '1px solid rgba(29, 185, 84, 0.24)',
    borderRadius: 10,
    padding: '7px 10px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  artWrapper: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 6,
  },
  ambientGlow: {
    position: 'absolute',
    inset: -18,
    borderRadius: 28,
    background:
      'radial-gradient(circle, rgba(29, 185, 84, 0.44) 0%, rgba(0, 240, 255, 0.14) 48%, transparent 72%)',
    filter: 'blur(24px)',
    pointerEvents: 'none',
    willChange: 'transform, opacity',
  },
  artBox: {
    position: 'relative',
    width: 204,
    height: 204,
    borderRadius: 14,
    overflow: 'hidden',
    boxShadow: '0 20px 54px rgba(0, 0, 0, 0.65)',
    border: '1px solid rgba(255, 255, 255, 0.08)',
  },
  artSpacer: {
    width: 204,
    height: 204,
  },
  art: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  artPlaceholder: {
    width: '100%',
    height: '100%',
    background: 'linear-gradient(145deg, #171f17 0%, #0e130e 100%)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 56,
    color: '#4c5c4c',
  },
  expandBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 30,
    height: 30,
    borderRadius: 9,
    border: '1px solid rgba(255, 255, 255, 0.18)',
    backgroundColor: 'rgba(10, 13, 10, 0.72)',
    backdropFilter: 'blur(8px)',
    color: '#f3f7f3',
    fontSize: 14,
    fontWeight: 700,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  },
  meta: { textAlign: 'center', width: '100%' },
  track: { margin: '0 0 6px', fontSize: 17, fontWeight: 700, color: WHITE },
  artist: { margin: 0, fontSize: 13, color: MUTED },
  controls: { display: 'flex', alignItems: 'center', gap: 24 },
  btn: {
    background: 'none',
    border: 'none',
    color: MUTED,
    fontSize: 22,
    cursor: 'pointer',
    padding: 8,
  },
  playBtn: {
    width: 54,
    height: 54,
    borderRadius: '50%',
    background: 'linear-gradient(135deg, #22e568 0%, #1DB954 100%)',
    border: 'none',
    color: '#050805',
    fontSize: 20,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    fontWeight: 800,
    boxShadow: '0 0 22px rgba(29, 185, 84, 0.35)',
  },

  // Vibe / Search Segmented Control
  segmentedRow: {
    display: 'flex',
    justifyContent: 'flex-end',
    marginBottom: 9,
  },
  segmentedTrack: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    padding: 3,
    borderRadius: 999,
    backgroundColor: '#0c100c',
    border: `1px solid ${LINE}`,
  },
  segmentedBtn: (active) => ({
    position: 'relative',
    background: 'none',
    border: 'none',
    color: active ? '#050805' : MUTED,
    padding: '5px 13px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 800,
    letterSpacing: '0.6px',
    cursor: 'pointer',
    transition: 'color 180ms ease',
  }),
  segmentedActiveBg: {
    position: 'absolute',
    inset: 0,
    borderRadius: 999,
    background: 'linear-gradient(135deg, #22e568 0%, #1DB954 100%)',
    zIndex: 0,
  },
  segmentedLabel: {
    position: 'relative',
    zIndex: 1,
  },
  inputShell: {
    minWidth: 0,
    flex: 1,
  },
  modeInput: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '9px 13px',
    borderRadius: 20,
    border: `1px solid #243024`,
    background: '#0d110d',
    color: WHITE,
    fontSize: 13,
    outline: 'none',
  },
  generateBtn: {
    background: '#121612',
    border: `1px solid ${GREEN}`,
    color: GREEN_BRIGHT,
    borderRadius: 999,
    padding: '8px 15px',
    fontSize: 12,
    fontWeight: 800,
    letterSpacing: '0.6px',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    whiteSpace: 'nowrap',
  },

  // Dynamic Target Energy Slider
  energyWrap: { width: '100%', display: 'flex', flexDirection: 'column', gap: 10 },
  energyHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  energyLabel: { fontSize: 10, fontWeight: 700, letterSpacing: '3px', color: MUTED },
  energyReadoutGroup: { display: 'flex', alignItems: 'center', gap: 8 },
  energyTierChip: {
    fontSize: 9,
    fontWeight: 800,
    letterSpacing: '1.2px',
    border: '1px solid',
    borderRadius: 999,
    padding: '2px 8px',
  },
  energyValue: { fontSize: 14, fontWeight: 800, color: GREEN_BRIGHT, fontFamily: 'monospace' },
  energySliderBox: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    height: 24,
  },
  energyTrackBase: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 6,
    borderRadius: 999,
    backgroundColor: '#1b241b',
    overflow: 'visible',
    pointerEvents: 'none',
  },
  energyTrackGlow: {
    position: 'absolute',
    inset: -3,
    borderRadius: 999,
    filter: 'blur(8px)',
    transformOrigin: 'left center',
    willChange: 'transform, opacity',
  },
  energyTrackFill: {
    position: 'absolute',
    inset: 0,
    borderRadius: 999,
    transformOrigin: 'left center',
    willChange: 'transform',
  },
  slider: { width: '100%', accentColor: GREEN, cursor: 'pointer', height: 4 },
  sliderTicks: { display: 'flex', justifyContent: 'space-between', fontSize: 11, color: MUTED },

  switchRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, textAlign: 'left' },
  switchLabel: { fontSize: 13, fontWeight: 700, color: WHITE },
  switchHint: { fontSize: 11, color: MUTED, marginTop: 2, fontFamily: 'monospace', lineHeight: 1.5 },
  switchTrack: (on) => ({
    width: 44,
    height: 24,
    borderRadius: 12,
    border: 'none',
    padding: 2,
    cursor: 'pointer',
    background: on ? GREEN : '#334033',
    transition: 'background 0.2s ease',
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: on ? 'flex-end' : 'flex-start',
  }),
  switchKnob: { width: 20, height: 20, borderRadius: '50%', background: WHITE, display: 'block' },

  queueBtn: {
    background: 'rgba(29, 185, 84, 0.06)',
    border: `1px solid ${GREEN}`,
    color: GREEN_BRIGHT,
    borderRadius: 50,
    padding: '10px 20px',
    fontSize: 12,
    fontWeight: 800,
    letterSpacing: '1px',
    cursor: 'pointer',
  },
  status: (kind) => ({
    margin: 0,
    fontSize: 12,
    lineHeight: 1.5,
    textAlign: 'left',
    color: kind === 'error' ? '#FF6B6B' : kind === 'ok' ? GREEN_BRIGHT : MUTED,
  }),
  vibeChip: {
    border: `1px solid #263426`,
    background: '#161c16',
    color: '#b4c4b4',
    padding: '5px 9px',
    borderRadius: 14,
    fontSize: 11,
  },

  // Inline Studio Views (AI Prompt DJ / Playlist Planner)
  viewWrap: {
    width: '100%',
    maxWidth: 740,
    margin: '0 auto',
    padding: '24px 20px 40px',
    boxSizing: 'border-box',
  },
  plannerCard: {
    background: CARD,
    border: `1px solid ${LINE}`,
    borderRadius: 20,
    padding: 26,
    display: 'flex',
    flexDirection: 'column',
    gap: 20,
    boxShadow: '0 24px 60px rgba(0, 0, 0, 0.5)',
  },
  viewSub: {
    margin: '6px 0 0',
    fontSize: 12,
    color: MUTED,
    textAlign: 'left',
  },
  drawerHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  curveRow: { display: 'flex', justifyContent: 'center' },
  plannerSliders: { display: 'flex', flexDirection: 'column', gap: 16 },
  plannerActions: { display: 'flex', gap: 10, flexWrap: 'wrap' },
};

export default DashboardPage;
