// client/src/utils/animations.js
// Centralized animation presets, springs, and GPU-composited variants for Arc-Stream.
// All variants animate strictly GPU-composited properties: transform, opacity, clip-path.

export const EASE_OUT_EXPO = [0.22, 1, 0.36, 1];
export const EASE_SMOOTH = [0.4, 0, 0.2, 1];

export const SPRING_SNAPPY = {
  type: 'spring',
  stiffness: 420,
  damping: 32,
  mass: 0.75,
};

export const SPRING_ELASTIC = {
  type: 'spring',
  stiffness: 380,
  damping: 26,
  mass: 0.8,
};

export const SPRING_SHARED_ELEMENT = {
  type: 'spring',
  stiffness: 300,
  damping: 30,
  mass: 0.85,
};

export const SPRING_RADAR = {
  stiffness: 185,
  damping: 22,
  mass: 0.85,
};

export const DURATIONS = {
  micro: 0.2,
  fast: 0.26,
  view: 0.34,
  reveal: 0.52,
  ambient: 2.8,
};

// 1. Activation Reveal: radial light wave across the dashboard when clicking "⚡ Activate"
export const activationRadialVariants = {
  initial: {
    clipPath: 'circle(0% at 50% 0%)',
    opacity: 0.85,
  },
  animate: {
    clipPath: 'circle(150% at 50% 0%)',
    opacity: 0,
    transition: {
      clipPath: { duration: 0.62, ease: EASE_OUT_EXPO },
      opacity: { duration: 0.62, ease: EASE_SMOOTH },
    },
  },
};

// Bento deck card locked/dimmed -> illuminated staggered reveal
export const deckCardVariants = {
  locked: {
    opacity: 0.72,
    scale: 0.992,
    y: 0,
    transition: { duration: 0.28, ease: EASE_SMOOTH },
  },
  unlocked: (index = 0) => ({
    opacity: 1,
    scale: 1,
    y: 0,
    transition: {
      duration: 0.48,
      delay: index * 0.065,
      ease: EASE_OUT_EXPO,
    },
  }),
};

// 2. Scroll-triggered viewport reveal (upward glide y: 24 -> 0 + fade-in)
export const scrollRevealVariants = {
  hidden: {
    opacity: 0,
    y: 24,
  },
  visible: (delay = 0) => ({
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.5,
      delay,
      ease: EASE_OUT_EXPO,
    },
  }),
};

// Top-border highlight sweep on viewport reveal or activation
export const topBorderSweepVariants = {
  hidden: {
    opacity: 0,
    scaleX: 0,
    x: '-35%',
  },
  visible: (delay = 0.08) => ({
    opacity: [0, 0.95, 0],
    scaleX: [0.15, 1, 0.25],
    x: ['-35%', '0%', '65%'],
    transition: {
      duration: 0.75,
      delay,
      ease: EASE_OUT_EXPO,
    },
  }),
};

// 3. Directional view switching between Live Deck / AI Prompt DJ / Playlist Planner
export const directionalViewVariants = {
  enter: (direction = 1) => ({
    opacity: 0,
    x: direction >= 0 ? 32 : -32,
  }),
  center: {
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.34,
      ease: EASE_OUT_EXPO,
    },
  },
  exit: (direction = 1) => ({
    opacity: 0,
    x: direction >= 0 ? -28 : 28,
    transition: {
      duration: 0.22,
      ease: EASE_SMOOTH,
    },
  }),
};

// 4. Sticky condensing navbar mini-player pill
export const miniPlayerVariants = {
  hidden: {
    opacity: 0,
    y: -12,
    scale: 0.94,
  },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.26,
      ease: EASE_OUT_EXPO,
    },
  },
  exit: {
    opacity: 0,
    y: -10,
    scale: 0.95,
    transition: {
      duration: 0.18,
      ease: EASE_SMOOTH,
    },
  },
};

// 5. Focus Mode hidden full-screen overlay
export const focusBackdropVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { duration: 0.35, ease: EASE_OUT_EXPO },
  },
  exit: {
    opacity: 0,
    transition: { duration: 0.24, ease: EASE_SMOOTH },
  },
};

export const focusContentVariants = {
  hidden: { opacity: 0, y: 18, scale: 0.97 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.42, delay: 0.06, ease: EASE_OUT_EXPO },
  },
  exit: {
    opacity: 0,
    y: 22,
    scale: 0.97,
    transition: { duration: 0.2, ease: EASE_SMOOTH },
  },
};

// 6. Queue & History list items (40ms staggered cascade)
export const queueItemVariants = {
  initial: {
    opacity: 0,
    y: 12,
    scale: 0.985,
  },
  animate: (index = 0) => ({
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.26,
      delay: Math.min(index * 0.04, 0.32),
      ease: EASE_OUT_EXPO,
    },
  }),
  exit: {
    opacity: 0,
    x: -14,
    scale: 0.97,
    transition: {
      duration: 0.18,
      ease: EASE_SMOOTH,
    },
  },
};

// 7. Vibe / Search segmented crossfade
export const segmentedContentVariants = {
  initial: { opacity: 0, y: 5 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.2, ease: EASE_OUT_EXPO },
  },
  exit: {
    opacity: 0,
    y: -5,
    transition: { duration: 0.15, ease: EASE_SMOOTH },
  },
};

// 8. Ambient Album Glow (breathes while playing, settles calmly when paused)
export const ambientGlowVariants = {
  paused: {
    scale: 0.92,
    opacity: 0.24,
    transition: { duration: 0.48, ease: EASE_OUT_EXPO },
  },
  playing: {
    scale: [0.97, 1.12, 0.97],
    opacity: [0.42, 0.78, 0.42],
    transition: {
      duration: DURATIONS.ambient,
      repeat: Infinity,
      ease: 'easeInOut',
    },
  },
};

// 9. Target Energy dynamic color temperature & glow interpolation (0.00 Chill -> 0.50 Mid -> 1.00 Hype)
const lerp = (a, b, t) => Math.round(a + (b - a) * t);

export const getEnergyTheme = (value = 0.5) => {
  const e = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0.5));

  // Cool Teal-Cyan (0.0) -> Signature Emerald (0.5) -> Electric Neon Lime-Gold (1.0)
  let r;
  let g;
  let b;
  if (e <= 0.5) {
    const t = e / 0.5;
    r = lerp(34, 29, t);
    g = lerp(211, 185, t);
    b = lerp(238, 84, t);
  } else {
    const t = (e - 0.5) / 0.5;
    r = lerp(29, 163, t);
    g = lerp(185, 245, t);
    b = lerp(84, 53, t);
  }

  const color = `rgb(${r}, ${g}, ${b})`;
  const glowAlpha = Number((0.18 + e * 0.48).toFixed(2));
  const glowRadius = Math.round(10 + e * 18);
  const tier = e < 0.34 ? 'Chill' : e < 0.68 ? 'Mid' : 'Hype';

  return {
    color,
    rgb: `${r}, ${g}, ${b}`,
    glow: `rgba(${r}, ${g}, ${b}, ${glowAlpha})`,
    softBg: `rgba(${r}, ${g}, ${b}, ${(0.08 + e * 0.1).toFixed(2)})`,
    glowRadius,
    tier,
  };
};
