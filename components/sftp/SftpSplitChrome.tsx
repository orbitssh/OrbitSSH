import { cn } from "../../lib/utils";

export const SFTP_TAB_BAR_FRAME_CLASSES = "h-8 shrink-0 border-b border-border/40 bg-secondary/30";

export function SftpPaneDivider({ wide, magnified }: { wide: boolean; magnified: boolean }) {
  if (magnified) return null;
  return (
    <div
      aria-hidden="true"
      data-section="sftp-pane-divider"
      className={cn(
        "pointer-events-none absolute z-30 bg-border/70",
        wide ? "inset-y-0 left-1/2 w-px" : "inset-x-0 top-1/2 h-px",
      )}
    />
  );
}

export function SftpTabBarSpacer({ wide, magnified, otherHasTabs }: {
  wide: boolean;
  magnified: boolean;
  otherHasTabs: boolean;
}) {
  if (!wide || magnified || !otherHasTabs) return null;
  return <div aria-hidden="true" data-section="sftp-tab-bar-spacer" className={SFTP_TAB_BAR_FRAME_CLASSES} />;
}
