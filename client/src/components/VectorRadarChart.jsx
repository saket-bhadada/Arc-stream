// client/src/components/VectorRadarChart.jsx
// Steady 7D Acoustic Vector Radar + always-visible static 7D feature readout.
import { useMemo } from 'react';

// Must match FEATURE_COLS order in ml_service/app/config.py
const AXES = ['Danceability', 'Energy', 'Key', 'Loudness', 'Mode', 'Tempo', 'Valence'];
const SHORT_LABELS = ['Dance', 'Energy', 'Key', 'Loud', 'Mode', 'Tempo', 'Valence'];
const NUM_AXES = AXES.length;

const CYAN = '#00F0FF';
const GREEN = '#1ED760';
const CX = 160;
const CY = 136;
const MAX_R = 92;
const RING_LEVELS = [0.25, 0.5, 0.75, 1];
const REFERENCE_BASELINE = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];

const isVec7 = (v) => Array.isArray(v) && v.length === 7 && v.every(Number.isFinite);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const euclidean = (a, b) => Math.sqrt(a.reduce((sum, x, i) => sum + (x - b[i]) ** 2, 0));

const affinity = (d) => {
  if (d < 0.15) return { label: 'High Acoustic Affinity', color: GREEN };
  if (d < 0.4) return { label: 'Moderate Affinity', color: '#F5C518' };
  return { label: 'Low Affinity — Big Jump', color: '#FF6B6B' };
};

const axisPoint = (index, ratio) => {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / NUM_AXES;
  return {
    x: CX + Math.cos(angle) * MAX_R * ratio,
    y: CY + Math.sin(angle) * MAX_R * ratio,
  };
};

const pointsToSvg = (values) =>
  values
    .map((val, i) => {
      const pt = axisPoint(i, val);
      return `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`;
    })
    .join(' ');

const StaticPolygon = ({ values, stroke, fill, dotColor, dashed = false }) => {
  const pts = pointsToSvg(values);

  return (
    <g>
      <polygon
        points={pts}
        fill={fill}
        stroke={stroke}
        strokeWidth={dashed ? 1.3 : 2}
        strokeDasharray={dashed ? '4 4' : undefined}
        strokeLinejoin="round"
      />
      {!dashed &&
        values.map((val, i) => {
          const pt = axisPoint(i, val);
          return (
            <circle
              key={AXES[i]}
              cx={pt.x}
              cy={pt.y}
              r={3.5}
              fill={dotColor}
              stroke="#0a0d0a"
              strokeWidth={1.5}
            />
          );
        })}
    </g>
  );
};

const VectorRadarChart = ({ currentTrackVector, predictedVector }) => {
  const hasCurrent = isVec7(currentTrackVector);
  const hasPredicted = isVec7(predictedVector);
  const isEmpty = !hasCurrent && !hasPredicted;

  const currentClamped = useMemo(
    () => (hasCurrent ? currentTrackVector.map(clamp01) : null),
    [hasCurrent, currentTrackVector],
  );
  const predictedClamped = useMemo(
    () => (hasPredicted ? predictedVector.map(clamp01) : null),
    [hasPredicted, predictedVector],
  );

  const distance = hasCurrent && hasPredicted ? euclidean(currentTrackVector, predictedVector) : null;
  const fit = distance !== null ? affinity(distance) : null;

  const ringPolygons = useMemo(
    () => RING_LEVELS.map((lvl) => pointsToSvg(Array(NUM_AXES).fill(lvl))),
    [],
  );

  return (
    <div style={styles.wrap}>
      {/* Steady Static 7D Radar */}
      <div style={styles.svgStage}>
        <svg
          viewBox="0 0 320 272"
          style={styles.svg}
          role="img"
          aria-label="7-dimensional acoustic feature radar chart"
        >
          {ringPolygons.map((pts, idx) => (
            <polygon
              key={RING_LEVELS[idx]}
              points={pts}
              fill="none"
              stroke={idx === ringPolygons.length - 1 ? '#2a3a2a' : '#1c261c'}
              strokeWidth={1}
              strokeDasharray={idx < ringPolygons.length - 1 ? '3 3' : undefined}
            />
          ))}

          {AXES.map((axis, i) => {
            const outer = axisPoint(i, 1);
            return (
              <line
                key={axis}
                x1={CX}
                y1={CY}
                x2={outer.x}
                y2={outer.y}
                stroke="#223022"
                strokeWidth={1}
              />
            );
          })}

          {isEmpty && (
            <StaticPolygon
              values={REFERENCE_BASELINE}
              stroke="rgba(29, 185, 84, 0.45)"
              fill="rgba(29, 185, 84, 0.08)"
              dotColor={GREEN}
              dashed
            />
          )}

          {currentClamped && (
            <StaticPolygon
              values={currentClamped}
              stroke={CYAN}
              fill="rgba(0, 240, 255, 0.24)"
              dotColor={CYAN}
            />
          )}

          {predictedClamped && (
            <StaticPolygon
              values={predictedClamped}
              stroke={GREEN}
              fill="rgba(30, 215, 96, 0.30)"
              dotColor={GREEN}
            />
          )}

          {AXES.map((axis, i) => {
            const lbl = axisPoint(i, 1.22);
            return (
              <text
                key={`label-${axis}`}
                x={lbl.x}
                y={lbl.y + 4}
                textAnchor="middle"
                fill="#a3b3a3"
                fontSize="10.5"
                fontWeight="600"
              >
                {SHORT_LABELS[i]}
              </text>
            );
          })}
        </svg>
      </div>

      {/* Legend */}
      <div style={styles.legend}>
        <span style={styles.legendItem}>
          <span style={{ ...styles.legendDot, backgroundColor: CYAN, opacity: hasCurrent ? 1 : 0.35 }} />
          Current Track
        </span>
        <span style={styles.legendItem}>
          <span style={{ ...styles.legendDot, backgroundColor: GREEN, opacity: hasPredicted ? 1 : 0.35 }} />
          AI Prediction (ẑ)
        </span>
      </div>

      {/* Always-Visible Static 7D Vector Readout Table */}
      <div style={styles.table} aria-label="7D Acoustic Vector values">
        <div style={styles.tableHead}>
          <span>FEATURE</span>
          <span style={{ textAlign: 'right', color: CYAN }}>CURRENT</span>
          <span style={{ textAlign: 'right', color: GREEN }}>AI ẑ</span>
        </div>

        {AXES.map((axis, i) => {
          const curVal = currentClamped ? currentClamped[i] : null;
          const predVal = predictedClamped ? predictedClamped[i] : null;
          return (
            <div key={axis} style={styles.row}>
              <div style={styles.rowLeft}>
                <span style={styles.axisName}>{axis}</span>
                <div style={styles.barTrack} aria-hidden="true">
                  {curVal !== null && (
                    <div
                      style={{
                        ...styles.barFill,
                        width: `${(curVal * 100).toFixed(1)}%`,
                        backgroundColor: CYAN,
                        opacity: 0.85,
                      }}
                    />
                  )}
                  {predVal !== null && (
                    <div
                      style={{
                        ...styles.barMarker,
                        left: `${(predVal * 100).toFixed(1)}%`,
                      }}
                    />
                  )}
                </div>
              </div>
              <span style={styles.valCell(curVal !== null)}>
                {curVal !== null ? curVal.toFixed(3) : '—'}
              </span>
              <span style={styles.valCell(predVal !== null)}>
                {predVal !== null ? predVal.toFixed(3) : '—'}
              </span>
            </div>
          );
        })}
      </div>

      {/* Fit / Status Summary */}
      {fit ? (
        <div style={{ ...styles.badge, color: fit.color, borderColor: fit.color }}>
          Euclidean Fit: {distance.toFixed(3)} • {fit.label}
        </div>
      ) : (
        <div style={styles.badgeMuted}>
          {isEmpty
            ? 'Waiting for a catalogued track or AI prediction'
            : hasPredicted
              ? 'Current track not in catalogue'
              : 'Waiting for first AI prediction'}
        </div>
      )}
    </div>
  );
};

const styles = {
  wrap: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 12,
    width: '100%',
  },
  svgStage: {
    width: '100%',
    maxWidth: 320,
    display: 'flex',
    justifyContent: 'center',
  },
  svg: {
    width: '100%',
    height: 'auto',
    display: 'block',
    overflow: 'visible',
  },
  legend: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    flexWrap: 'wrap',
  },
  legendItem: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
    color: '#9aa89a',
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: '50%',
  },
  table: {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    backgroundColor: '#0d110d',
    border: '1px solid #1e281e',
    borderRadius: 12,
    padding: '10px 12px',
    boxSizing: 'border-box',
  },
  tableHead: {
    display: 'grid',
    gridTemplateColumns: '1fr 62px 62px',
    gap: 8,
    fontSize: 9.5,
    fontWeight: 800,
    letterSpacing: '1.4px',
    color: '#768676',
    paddingBottom: 6,
    borderBottom: '1px solid #1b241b',
    textAlign: 'left',
  },
  row: {
    display: 'grid',
    gridTemplateColumns: '1fr 62px 62px',
    alignItems: 'center',
    gap: 8,
    padding: '2px 0',
  },
  rowLeft: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
    textAlign: 'left',
  },
  axisName: {
    fontSize: 11.5,
    fontWeight: 600,
    color: '#d4e0d4',
  },
  barTrack: {
    position: 'relative',
    width: '100%',
    height: 4,
    borderRadius: 999,
    backgroundColor: '#1b241b',
    overflow: 'visible',
  },
  barFill: {
    height: '100%',
    borderRadius: 999,
  },
  barMarker: {
    position: 'absolute',
    top: -2,
    bottom: -2,
    width: 3,
    borderRadius: 2,
    backgroundColor: GREEN,
    transform: 'translateX(-50%)',
    boxShadow: '0 0 6px rgba(30, 215, 96, 0.7)',
  },
  valCell: (hasValue) => ({
    textAlign: 'right',
    fontFamily: 'monospace',
    fontSize: 11.5,
    fontWeight: 700,
    color: hasValue ? '#f3f7f3' : '#536253',
  }),
  badge: {
    border: '1px solid',
    borderRadius: 20,
    padding: '6px 14px',
    fontSize: 12,
    fontWeight: 700,
    fontFamily: 'monospace',
    backgroundColor: 'rgba(10, 13, 10, 0.6)',
  },
  badgeMuted: {
    color: '#889988',
    fontSize: 11.5,
    fontFamily: 'monospace',
    textAlign: 'center',
  },
};

export default VectorRadarChart;
