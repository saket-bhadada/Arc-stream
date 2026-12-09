// client/src/components/QueueTray.jsx
// Displays upcoming predicted tracks and recent session history with staggered motion & skeleton loaders.
import { AnimatePresence, motion } from 'framer-motion';
import { SPRING_SNAPPY, queueItemVariants } from '../utils/animations';

const SKELETON_ROWS = [
  { titleW: '68%', artistW: '42%' },
  { titleW: '78%', artistW: '50%' },
  { titleW: '58%', artistW: '36%' },
  { titleW: '72%', artistW: '46%' },
];

const QueueTray = ({
  sessionHistory = [],
  upcomingQueue = [],
  currentEnergy,
  currentTrackId,
  isLoadingQueue = false,
}) => (
  <div style={styles.wrap}>
    <div style={styles.labelRow}>
      <span style={styles.label}>
        UP NEXT · {upcomingQueue.length}
        {Number.isFinite(currentEnergy) && ` · now ${currentEnergy.toFixed(2)}`}
      </span>
      {isLoadingQueue && <span style={styles.generatingTag}>GENERATING</span>}
    </div>

    <ul style={styles.list}>
      <AnimatePresence mode="popLayout" initial={false}>
        {isLoadingQueue &&
          SKELETON_ROWS.map((row, idx) => (
            <motion.li
              key={`skeleton-${idx}`}
              layout
              custom={idx}
              variants={queueItemVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className="arc-skeleton-row"
              aria-hidden="true"
            >
              <div style={{ ...styles.skelBar, width: row.titleW, height: 12, marginBottom: 6 }} />
              <div style={{ ...styles.skelBar, width: row.artistW, height: 9, opacity: 0.6 }} />
            </motion.li>
          ))}

        {!isLoadingQueue && upcomingQueue.length === 0 && (
          <motion.li
            key="empty-up-next"
            layout
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={styles.empty}
          >
            Queue is empty
          </motion.li>
        )}

        {upcomingQueue.map((t, i) => (
          <motion.li
            key={t.step != null ? `${t.track_id}-step-${t.step}` : `${t.track_id}-${i}`}
            layout="position"
            custom={i}
            variants={queueItemVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={{ layout: SPRING_SNAPPY }}
            style={styles.item}
          >
            <div style={styles.itemTop}>
              <div style={styles.name}>{t.track_name || t.track_id}</div>
              {typeof t.energy === 'number' && (
                <span style={styles.energyTag}>{t.energy.toFixed(2)}</span>
              )}
            </div>
            <div style={styles.artist}>{t.artists || t.artist_name || '—'}</div>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>

    <div style={{ ...styles.labelRow, marginTop: 10 }}>
      <span style={styles.label}>HISTORY · {sessionHistory.length}</span>
    </div>

    <ul style={styles.list}>
      <AnimatePresence mode="popLayout" initial={false}>
        {sessionHistory.length === 0 && (
          <motion.li
            key="empty-history"
            layout
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={styles.empty}
          >
            Nothing played yet
          </motion.li>
        )}

        {sessionHistory.map((t, i) => {
          const isCurrent = t.id === currentTrackId;
          return (
            <motion.li
              key={t.id}
              layout="position"
              custom={i}
              variants={queueItemVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              transition={{ layout: SPRING_SNAPPY }}
              style={{ ...styles.item, ...(isCurrent ? styles.current : null) }}
            >
              <div style={styles.itemTop}>
                <div style={styles.nameRow}>
                  {isCurrent && <span style={styles.currentDot} aria-hidden="true" />}
                  <div style={styles.name}>{t.name}</div>
                </div>
                {isCurrent && <span style={styles.playingChip}>NOW</span>}
              </div>
              <div style={styles.artist}>{t.artists || '—'}</div>
            </motion.li>
          );
        })}
      </AnimatePresence>
    </ul>
  </div>
);

const styles = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 8, height: '100%', overflowY: 'auto' },
  labelRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  label: { fontSize: 10, fontWeight: 700, letterSpacing: '2.2px', color: '#8f9f8f' },
  generatingTag: {
    fontSize: 9,
    fontWeight: 800,
    letterSpacing: '1.2px',
    color: '#22e568',
    backgroundColor: 'rgba(29, 185, 84, 0.14)',
    border: '1px solid rgba(29, 185, 84, 0.35)',
    borderRadius: 999,
    padding: '2px 8px',
  },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  item: {
    background: '#161b16',
    border: '1px solid #222d22',
    borderRadius: 10,
    padding: '9px 11px',
    textAlign: 'left',
  },
  current: {
    borderColor: 'rgba(29, 185, 84, 0.72)',
    background: 'linear-gradient(135deg, rgba(29, 185, 84, 0.12) 0%, #161b16 100%)',
  },
  itemTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  nameRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    minWidth: 0,
  },
  currentDot: {
    width: 7,
    height: 7,
    borderRadius: '50%',
    backgroundColor: '#22e568',
    boxShadow: '0 0 8px #22e568',
    flexShrink: 0,
  },
  name: {
    fontSize: 13,
    fontWeight: 600,
    color: '#f3f7f3',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  artist: {
    fontSize: 11,
    color: '#8f9f8f',
    marginTop: 2,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  energyTag: {
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: 700,
    color: '#22e568',
    flexShrink: 0,
  },
  playingChip: {
    fontSize: 9,
    fontWeight: 800,
    letterSpacing: '1px',
    color: '#060906',
    backgroundColor: '#22e568',
    borderRadius: 999,
    padding: '2px 7px',
    flexShrink: 0,
  },
  skelBar: {
    borderRadius: 4,
    backgroundColor: '#222d22',
  },
  empty: { fontSize: 12, color: '#788878', padding: '6px 2px', textAlign: 'left' },
};

export default QueueTray;
