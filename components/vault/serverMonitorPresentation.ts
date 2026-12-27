import type { I18nContextValue } from "../../application/i18n/I18nProvider";
import type { ServerMonitorController } from "../../application/state/useServerMonitor";
import type { Host } from "../../domain/models";
import type { MonitorHostState, MonitorPoint } from "../../domain/monitorRuntime";
import { formatMonitorRate } from "../../domain/monitorFormatting";
import { isFreshMonitorHost } from "../../domain/serverMonitor";

export type ServerSort = "cpu" | "memory" | "net" | "name";
export const unknownValue = "--";
export const metric = (n: unknown, max = Infinity): number | null =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max ? n : null;
/** Preserve zero vs missing and low but nonzero rates on quiet links. */
export function formatServerRate(n: number | null) {
  if (n == null || !Number.isFinite(n) || n < 0) return unknownValue;
  if (n >= 1000) return formatMonitorRate(n);
  return n > 0 && n < 0.1 ? "<0.1 B/s" : Number(n.toFixed(1)) + " B/s";
}
export const asPercent = (n: number | null) => n == null ? unknownValue : Math.round(n) + "%";
export const matchesHost = (h: Host, query: string) => [h.label, h.hostname, h.group].some(v =>
  (v ?? "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
export function formatSampleTime(at: number | null, locale: string) {
  return at == null || at <= 0 ? unknownValue : new Date(at).toLocaleTimeString(locale, {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}
export function formatUptime(n: number | null, t: I18nContextValue["t"]) {
  if (n == null) return unknownValue;
  const minutes = Math.floor(n / 60) % 60, hours = Math.floor(n / 3600) % 24, days = Math.floor(n / 86400);
  return days ? t("systemManager.overview.duration.daysHours", {days, hours})
    : hours ? t("systemManager.overview.duration.hoursMinutes", {hours, minutes})
    : t("systemManager.overview.duration.minutes", {minutes});
}

export type MonitorRow = ReturnType<typeof serverMonitorRow>;
export function serverMonitorRow(host: Host, monitor: Pick<ServerMonitorController,
  "states" | "now" | "interval" | "paused" | "localOffline" | "unavailable" | "detailHostId">) {
  const state: MonitorHostState | undefined = monitor.states[host.id];
  const point: MonitorPoint | undefined = state?.points.at(-1);
  const interval = monitor.detailHostId === host.id ? 5 : monitor.interval;
  const fresh = !monitor.paused && !monitor.localOffline && !monitor.unavailable &&
    isFreshMonitorHost(state, monitor.now, interval);
  const stats = fresh ? state?.stats : null;
  // All per-host values come from the same confirmed read. State transitions and GPU
  // notifications are not successful SSH samples and must not advance the display clock.
  const at = metric(state?.at, monitor.now) || metric(point?.at, monitor.now) || null;
  const memUsed = metric(stats?.memUsed), memTotal = metric(stats?.memTotal);
  const status = monitor.paused ? "paused" : monitor.localOffline || monitor.unavailable ? "unavailable"
    : state?.status === "live" ? fresh ? "live" : "stale" : state?.status ?? "queued";
  return { host, state, status, at, fresh,
    cpu: metric(stats?.cpu, 100), memory: memUsed != null && memTotal != null && memTotal > 0 ? metric(memUsed / memTotal * 100, 100) : null,
    disk: metric(stats?.diskPercent, 100), rx: stats?.networkReady === true ? metric(stats.netRxSpeed) : null,
    tx: stats?.networkReady === true ? metric(stats.netTxSpeed) : null, uptime: metric(stats?.uptimeSeconds), stats };
}

export function statusKey(status: MonitorRow["status"]) {
  switch (status) {
    case "paused": return "serverMonitor.paused";
    case "unavailable": return "serverMonitor.sampleFailed";
    case "disconnected": case "offline": return "serverMonitor.failed";
    case "limit": return "serverMonitor.statusLimit";
    default: return "monitor.status." + status;
  }
}
export function compareRows(a: MonitorRow, b: MonitorRow, sort: ServerSort, locale: string) {
  const value = (r: MonitorRow) => sort === "net" ? (r.rx == null || r.tx == null ? null : r.rx + r.tx)
    : sort === "cpu" || sort === "memory" ? r[sort] : null;
  const x = value(a), y = value(b);
  if (x != null && y != null && x !== y) return y - x;
  if ((x == null) !== (y == null)) return x == null ? 1 : -1;
  return (a.host.label || a.host.hostname).localeCompare(b.host.label || b.host.hostname, locale, { numeric:true }) ||
    a.host.id.localeCompare(b.host.id);
}
