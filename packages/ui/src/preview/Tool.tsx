import type { ReactNode } from "react";

export function Tool({ label, children, run, pressed, disabled }: {
  label: string; children: ReactNode; run(): void; pressed?: boolean; disabled?: boolean;
}) {
  return <button className="emp-icon-button" type="button" aria-pressed={pressed} title={label}
    aria-label={label} disabled={disabled} onClick={run}>{children}</button>;
}
