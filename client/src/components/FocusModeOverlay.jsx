// client/src/components/FocusModeOverlay.jsx
import { useEffect } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  SPRING_SHARED_ELEMENT,
  SPRING_SNAPPY,
  ambientGlowVariants,
  focusBackdropVariants,
  focusContentVariants,
} from '../utils/animations';

const FocusModeOverlay = ({
  albumArt,
  trackName,
  artistName,
  isPlaying,
  isActive,
  onClose,
  onPrev,
  onTogglePlay,
  onNext,
}) => {
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === ' ' && e.target === document.body) {
        e.preventDefault();
        onTogglePlay?.();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose, onTogglePlay]);

  const handleDragEnd = (_event, info) => {
    if (info.offset.y > 105 || info.velocity.y > 460) {
      onClose();
    }
  };

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={`Focus mode: ${trackName}`}
      variants={focusBackdropVariants}
      initial="hidden"
      animate="visible"
      exit="exit"
      style={s.backdrop}
      onClick={onClose}
    >
      {/* Slowly drifting blurred gradient backdrop derived from album art */}
      <div style={s.backdropLayer} aria-hidden="true">
        {albumArt ? (
          <>
            <img
              src={albumArt}
              alt=""
              className="arc-focus-drift-a"
              style={s.blurredArtPrimary}
            />
            <img
              src={albumArt}
              alt=""
              className="arc-focus-drift-b"
              style={s.blurredArtSecondary}
            />
          </>
        ) : (
          <>
            <div className="arc-focus-drift-a" style={s.fallbackOrbA} />
            <div className="arc-focus-drift-b" style={s.fallbackOrbB} />
          </>
        )}
        <div style={s.vignette} />
      </div>

      {/* Swipeable Focus Stage */}
      <motion.div
        drag={prefersReducedMotion ? false : 'y'}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.06, bottom: 0.48 }}
        onDragEnd={handleDragEnd}
        style={s.stage}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar: swipe grabber + status + close */}
        <motion.div variants={focusContentVariants} style={s.topBar}>
          <div style={s.liveTag}>
            <span style={s.liveDot(isActive && isPlaying)} />
            <span>{isPlaying ? 'NOW PLAYING · FOCUS MODE' : 'PAUSED · FOCUS MODE'}</span>
          </div>
          <div style={s.grabHandle} title="Swipe down to close" />
          <motion.button
            type="button"
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.94 }}
            transition={SPRING_SNAPPY}
            onClick={onClose}
            style={s.closeBtn}
            aria-label="Close Focus Mode"
          >
            ✕ ESC
          </motion.button>
        </motion.div>

        {/* Centerpiece shared-element Album Artwork with ambient breathing glow */}
        <div style={s.artStage}>
          <motion.div
            aria-hidden="true"
            variants={ambientGlowVariants}
            animate={isPlaying && !prefersReducedMotion ? 'playing' : 'paused'}
            style={s.artGlow}
          />
          <motion.div
            layoutId={prefersReducedMotion ? undefined : 'now-playing-artwork'}
            transition={SPRING_SHARED_ELEMENT}
            style={s.artFrame}
          >
            {albumArt ? (
              <img src={albumArt} alt={trackName} style={s.artImg} />
            ) : (
              <div style={s.artPlaceholder}>♪</div>
            )}
          </motion.div>
        </div>

        {/* Track Meta & Large Transport Controls */}
        <motion.div variants={focusContentVariants} style={s.lowerDeck}>
          <div style={s.meta}>
            <h2 style={s.trackTitle}>{trackName}</h2>
            <p style={s.artistName}>{artistName}</p>
          </div>

          <div style={s.controls}>
            <motion.button
              type="button"
              whileHover={{ scale: 1.12, color: '#ffffff' }}
              whileTap={{ scale: 0.9 }}
              transition={SPRING_SNAPPY}
              onClick={onPrev}
              style={s.transportBtn}
              aria-label="Previous track"
            >
              ⏮
            </motion.button>
            <motion.button
              type="button"
              whileHover={{ scale: 1.07 }}
              whileTap={{ scale: 0.92 }}
              transition={SPRING_SNAPPY}
              onClick={onTogglePlay}
              style={s.playBtn}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? '⏸' : '▶'}
            </motion.button>
            <motion.button
              type="button"
              whileHover={{ scale: 1.12, color: '#ffffff' }}
              whileTap={{ scale: 0.9 }}
              transition={SPRING_SNAPPY}
              onClick={onNext}
              style={s.transportBtn}
              aria-label="Next track"
            >
              ⏭
            </motion.button>
          </div>

          <p style={s.dismissHint}>Swipe down or press ESC to return to the deck</p>
        </motion.div>
      </motion.div>
    </motion.div>
  );
};

const s = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 90,
    backgroundColor: '#060906',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    touchAction: 'none',
  },
  backdropLayer: {
    position: 'absolute',
    inset: '-15%',
    pointerEvents: 'none',
    overflow: 'hidden',
  },
  blurredArtPrimary: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    filter: 'blur(72px) saturate(1.45)',
    opacity: 0.42,
  },
  blurredArtSecondary: {
    position: 'absolute',
    inset: '-10%',
    width: '120%',
    height: '120%',
    objectFit: 'cover',
    filter: 'blur(110px) saturate(1.6) hue-rotate(16deg)',
    opacity: 0.28,
    mixBlendMode: 'screen',
  },
  fallbackOrbA: {
    position: 'absolute',
    top: '12%',
    left: '18%',
    width: '55vmax',
    height: '55vmax',
    borderRadius: '50%',
    background: 'radial-gradient(circle, rgba(29, 185, 84, 0.34) 0%, transparent 70%)',
    filter: 'blur(60px)',
  },
  fallbackOrbB: {
    position: 'absolute',
    bottom: '8%',
    right: '14%',
    width: '50vmax',
    height: '50vmax',
    borderRadius: '50%',
    background: 'radial-gradient(circle, rgba(0, 240, 255, 0.22) 0%, transparent 70%)',
    filter: 'blur(70px)',
  },
  vignette: {
    position: 'absolute',
    inset: 0,
    background: 'radial-gradient(circle at 50% 45%, rgba(10, 13, 10, 0.28) 0%, rgba(7, 10, 7, 0.88) 76%)',
  },
  stage: {
    position: 'relative',
    zIndex: 2,
    width: 'min(640px, 92vw)',
    maxHeight: '92vh',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 28,
    padding: '24px 28px 30px',
    borderRadius: 28,
    background: 'rgba(14, 19, 14, 0.56)',
    border: '1px solid rgba(255, 255, 255, 0.08)',
    backdropFilter: 'blur(24px)',
    boxShadow: '0 32px 90px rgba(0, 0, 0, 0.72)',
    cursor: 'grab',
  },
  topBar: {
    width: '100%',
    display: 'grid',
    gridTemplateColumns: '1fr auto 1fr',
    alignItems: 'center',
    gap: 12,
  },
  liveTag: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 10,
    fontWeight: 800,
    letterSpacing: '2px',
    color: '#b7c7b7',
    justifySelf: 'start',
  },
  liveDot: (active) => ({
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: active ? '#22e568' : '#657565',
    boxShadow: active ? '0 0 12px #22e568' : 'none',
  }),
  grabHandle: {
    width: 44,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
    justifySelf: 'center',
  },
  closeBtn: {
    justifySelf: 'end',
    background: 'rgba(18, 24, 18, 0.75)',
    border: '1px solid rgba(255, 255, 255, 0.14)',
    color: '#d8e4d8',
    borderRadius: 999,
    padding: '6px 13px',
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '1px',
    cursor: 'pointer',
  },
  artStage: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  artGlow: {
    position: 'absolute',
    inset: -26,
    borderRadius: 36,
    background:
      'radial-gradient(circle, rgba(29, 185, 84, 0.45) 0%, rgba(0, 240, 255, 0.16) 45%, transparent 72%)',
    filter: 'blur(30px)',
    pointerEvents: 'none',
  },
  artFrame: {
    position: 'relative',
    width: 'min(330px, 68vw)',
    height: 'min(330px, 68vw)',
    borderRadius: 20,
    overflow: 'hidden',
    boxShadow: '0 26px 70px rgba(0, 0, 0, 0.78)',
    border: '1px solid rgba(255, 255, 255, 0.12)',
    backgroundColor: '#121612',
  },
  artImg: {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    display: 'block',
  },
  artPlaceholder: {
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 88,
    color: '#4c5c4c',
    background: 'linear-gradient(145deg, #161d16 0%, #0d120d 100%)',
  },
  lowerDeck: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 20,
  },
  meta: {
    textAlign: 'center',
    maxWidth: '100%',
  },
  trackTitle: {
    margin: '0 0 6px',
    fontSize: 'clamp(22px, 3.6vw, 30px)',
    fontWeight: 800,
    color: '#f5fbf5',
    letterSpacing: '-0.6px',
    lineHeight: 1.2,
  },
  artistName: {
    margin: 0,
    fontSize: 15,
    color: '#a3b5a3',
    fontWeight: 500,
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    gap: 32,
  },
  transportBtn: {
    background: 'rgba(255, 255, 255, 0.06)',
    border: '1px solid rgba(255, 255, 255, 0.1)',
    color: '#c8d6c8',
    width: 54,
    height: 54,
    borderRadius: '50%',
    fontSize: 22,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  },
  playBtn: {
    width: 74,
    height: 74,
    borderRadius: '50%',
    background: 'linear-gradient(135deg, #22e568 0%, #1DB954 100%)',
    border: 'none',
    color: '#050805',
    fontSize: 28,
    fontWeight: 900,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    boxShadow: '0 0 32px rgba(29, 185, 84, 0.5)',
  },
  dismissHint: {
    margin: 0,
    fontSize: 11,
    letterSpacing: '0.6px',
    color: '#738573',
  },
};

export default FocusModeOverlay;
