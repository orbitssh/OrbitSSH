import React from 'react';

interface AppWordmarkProps {
  accessibleLabel?: string;
  className?: string;
}

export const AppWordmark: React.FC<AppWordmarkProps> = ({ accessibleLabel, className }) => (
  <span className={`inline-flex items-center font-bold tracking-tight ${className ?? ''}`}>
    <span role={accessibleLabel ? 'img' : undefined} aria-label={accessibleLabel} aria-hidden={accessibleLabel ? undefined : true}>OrbitSSH</span>
  </span>
);

export default AppWordmark;
