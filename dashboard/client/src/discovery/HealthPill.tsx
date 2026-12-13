import type { Health } from "./types";

// health status label
const LOOK: Record<Health, { icon: string; label: string }> = {
  up: { icon: "✔", label: "UP" },
  slow: { icon: "⏳", label: "SLOW" },
  error: { icon: "⚠", label: "ERROR" },
  down: { icon: "✖", label: "DOWN" },
};

export function HealthPill({ health }: { health: Health }) {
  const { icon, label } = LOOK[health];
  return <span className={`pill ${health}`}><span aria-hidden="true">{icon}</span> {label}</span>;
}
