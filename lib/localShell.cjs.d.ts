type SharedLocalShellType = "posix" | "fish" | "powershell" | "cmd" | "unknown";
type SharedLocalOs = "linux" | "macos" | "windows";
type SharedDesktopPlatform = "darwin" | "win32" | "linux";

declare module "./localShell.cjs" {
  export function detectDesktopPlatform(platformLike?: string, userAgent?: string): SharedDesktopPlatform | undefined;
  export function detectLocalOs(platformLike?: string): SharedLocalOs;
  export function classifyLocalShellType(
    shellPath: string | undefined,
    platformLike?: string,
  ): SharedLocalShellType;
  export function isWindowsAppExecutionAliasPath(filePath: string): boolean;
  export function isDiscoveredGitBash(shell?: string, discoveredCommand?: string): boolean;
  export function isDiscoveredCygwin(shell?: string, discoveredCommand?: string): boolean;
}

declare module "@/lib/localShell.cjs" {
  export function detectDesktopPlatform(platformLike?: string, userAgent?: string): SharedDesktopPlatform | undefined;
  export function detectLocalOs(platformLike?: string): SharedLocalOs;
  export function classifyLocalShellType(
    shellPath: string | undefined,
    platformLike?: string,
  ): SharedLocalShellType;
  export function isWindowsAppExecutionAliasPath(filePath: string): boolean;
  export function isDiscoveredGitBash(shell?: string, discoveredCommand?: string): boolean;
  export function isDiscoveredCygwin(shell?: string, discoveredCommand?: string): boolean;
}
