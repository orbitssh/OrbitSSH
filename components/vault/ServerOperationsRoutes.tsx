import React, { lazy, Suspense, useEffect, useState } from 'react';
import type { Host } from '../../domain/models';
type Props = {
  enabled: boolean; section: string; hosts: Host[];
  onAdd: () => void; onEdit: (host: Host) => void; onConnect: (host: Host) => void;
};
type BillingPage = React.ComponentType<{enabled: boolean; hosts: Host[]; onAddHost: () => void; onEditHost: (host: Host) => void}>;
type MonitorRoom = React.ComponentType<{selected: boolean; hosts: Host[]; onConnect: (host: Host) => void}>;

export function createServerOperationsRoutes(Billing: BillingPage, Monitor: MonitorRoom) {
  function AuthorizedRoutes({ section, hosts, onAdd, onEdit, onConnect }: Omit<Props, 'enabled'>) {
    const [visited, setVisited] = useState(false);
    const isMonitor = section === 'server-monitor';
    useEffect(() => { if (isMonitor) setVisited(true); }, [isMonitor]);
    return <>
      {section === 'server-billing' && <Suspense fallback={null}><Billing enabled hosts={hosts} onAddHost={onAdd} onEditHost={onEdit} /></Suspense>}
      {(visited || isMonitor) && <Suspense fallback={null}><Monitor selected={isMonitor} hosts={hosts} onConnect={onConnect} /></Suspense>}
    </>;
  }
  return function ServerOperationsRoutes({ enabled, ...props }: Props) {
    // Unmounting destroys the visit and any background-monitoring permission.
    return enabled ? <AuthorizedRoutes {...props} /> : null;
  };
}
export const ServerOperationsRoutes = createServerOperationsRoutes(lazy(() => import('../billing/ServerBillingDashboard')), lazy(() => import('./ServerMonitorWorkspace')));
