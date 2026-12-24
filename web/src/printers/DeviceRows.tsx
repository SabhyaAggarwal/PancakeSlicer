import { useId, type ReactNode } from 'react';

export function Card({ title, action, className = '', children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`device-card ${className}`}>{action ? <div className="device-card-head"><h2>{title}</h2>{action}</div> : <h2>{title}</h2>}{children}</section>;
}

export function ControlRow({ label, children }: { label: string; children(labelId: string): ReactNode }) {
  const id = useId();
  return <div className="device-row" role="group" aria-labelledby={id}><span id={id} className="device-row-label">{label}</span>{children(id)}</div>;
}

export const ControlError = ({ error }: { error: string | null }) => error ? <span className="control-error device-control-error" role="status">{error}</span> : null;
