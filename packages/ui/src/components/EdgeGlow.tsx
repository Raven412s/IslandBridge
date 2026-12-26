import type { DeviceEdge } from '@islandbridge/shared';
import { motion } from 'framer-motion';

export interface EdgeGlowProps {
  edge: DeviceEdge;
  deviceName?: string;
  progressPct?: number;
  label?: string;
}

/**
 * Purely visual directional hairline glow inset inside the rounded island shell.
 * Never renders a separate floating badge that could overlap header tabs or buttons.
 */
export function EdgeGlow({ edge }: EdgeGlowProps) {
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
    </motion.div>
  );
}
