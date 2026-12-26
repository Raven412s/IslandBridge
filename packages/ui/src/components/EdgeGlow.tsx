import type { DeviceEdge } from '@islandbridge/shared';
import { motion } from 'framer-motion';
import { edgeArrow } from '../utils/format';

export interface EdgeGlowProps {
  edge: DeviceEdge;
  deviceName: string;
  progressPct?: number;
  label?: string;
}

export function EdgeGlow({ edge, deviceName, progressPct, label }: EdgeGlowProps) {
  const arrow = edgeArrow(edge);
  const text =
    label ??
    (edge === 'right' ? `${deviceName} ${arrow}` : `${arrow} ${deviceName}`);

  return (
    <motion.div
      data-testid="edge-glow"
      data-edge={edge}
      className="ib-edge-glow"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      aria-hidden="true"
    >
      <div className="ib-edge-glow__aura" />
      <div className="ib-edge-glow__rail" />
      <div className="ib-edge-glow__badge">
        <span className="ib-dot" />
        <span>{text}</span>
        {typeof progressPct === 'number' && (
          <span className="ib-subtle">{Math.round(progressPct)}%</span>
        )}
      </div>
    </motion.div>
  );
}
