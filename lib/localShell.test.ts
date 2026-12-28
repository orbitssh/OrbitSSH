import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

import { classifyLocalShellType, detectDesktopPlatform, detectLocalOs, isDiscoveredGitBash } from "./localShell";
import { isMacPlatform } from "./utils";

const require = createRequire(import.meta.url);
const cjsLocalShell = require("./localShell.cjs") as {
  classifyLocalShellType: typeof classifyLocalShellType;
  detectLocalOs: typeof detectLocalOs;
  detectDesktopPlatform: typeof detectDesktopPlatform;
  isDiscoveredGitBash: typeof isDiscoveredGitBash;
};

test("local shell classification is shared between renderer and CommonJS bridge", () => {
  const cases: Array<[string | undefined, string | undefined, ReturnType<typeof classifyLocalShellType>]> = [
    ["/bin/zsh", "MacIntel", "posix"],
    ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "Win32", "powershell"],
    ["C:\\Windows\\System32\\cmd.exe", "Win32", "cmd"],
    ["C:\\Windows\\System32\\wsl.exe", "Win32", "posix"],
    ["C:\\msys64\\usr\\bin\\bash.exe", "Win32", "posix"],
    ["wsl-ubuntu", "Win32", "posix"],
    ["git-bash", "Win32", "posix"],
    ["cygwin", "Win32", "posix"],
    ["fish", "linux", "fish"],
    // Disambiguated Unix discovery IDs are path slugs (shell path with
    // separators replaced by "-"); classification resolves their basename.
    ["bin-bash", "Darwin", "posix"],
    ["opt-homebrew-bin-bash", "Darwin", "posix"],
    ["usr-local-bin-zsh", "Darwin", "posix"],
    ["opt-homebrew-bin-fish", "Darwin", "fish"],
    ["", "Win32", "powershell"],
    [undefined, "MacIntel", "posix"],
    [undefined, "darwin", "posix"],
    [undefined, "Linux x86_64", "posix"],
    ["custom-shell", "linux", "unknown"],
  ];

  for (const [shellPath, platform, expected] of cases) {
    assert.equal(classifyLocalShellType(shellPath, platform), expected);
    assert.equal(cjsLocalShell.classifyLocalShellType(shellPath, platform), expected);
  }
});

test("local OS detection is shared between renderer and CommonJS bridge", () => {
  assert.equal(detectLocalOs("MacIntel"), "macos");
  assert.equal(cjsLocalShell.detectLocalOs("MacIntel"), "macos");
  assert.equal(detectLocalOs("Win32"), "windows");
  assert.equal(cjsLocalShell.detectLocalOs("Win32"), "windows");
  assert.equal(detectLocalOs("darwin"), "macos");
  assert.equal(cjsLocalShell.detectLocalOs("darwin"), "macos");
  assert.equal(detectLocalOs("android"), "linux");
});

test("native and renderer platform tokens never mistake Darwin or unknowns for Windows", () => {
  const cases: Array<[string | undefined, string | undefined, ReturnType<typeof detectDesktopPlatform>]> = [
    ["darwin", undefined, "darwin"],
    ["Darwin", undefined, "darwin"],
    ["MacIntel", undefined, "darwin"],
    ["MacARM64", undefined, "darwin"],
    ["", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", "darwin"],
    ["win32", undefined, "win32"],
    ["Win64", undefined, "win32"],
    ["", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "win32"],
    ["linux", undefined, "linux"],
    ["Linux x86_64", undefined, "linux"],
    ["X11", undefined, "linux"],
    ["Wayland", undefined, "linux"],
    ["", "Mozilla/5.0 (X11; Linux x86_64)", "linux"],
    ["", "Mozilla/5.0 (Linux; Wayland)", "linux"],
    ["Linux armv8l", "Mozilla/5.0 (Linux; Android 15; Pixel)", undefined],
    ["", "Mozilla/5.0 (X11; CrOS x86_64)", undefined],
    ["Win32", "Windows Phone 10.0", undefined],
    ["unknown", "something-windowslike", undefined],
    [undefined, undefined, undefined],
  ];
  for (const [platform, ua, expected] of cases) {
    assert.equal(detectDesktopPlatform(platform, ua), expected, platform || ua);
    assert.equal(cjsLocalShell.detectDesktopPlatform(platform, ua), expected, platform || ua);
  }
});

test("Git Bash discovery matching is shared between renderer and CommonJS bridge", () => {
  const discovered = "C:\\Program Files\\Git\\bin\\bash.exe";
  for (const [shell, expected] of [
    ["git-bash", true],
    ["c:/program files/git/bin/bash.exe", true],
    ["wsl-ubuntu", false],
    [undefined, false],
  ] as const) {
    assert.equal(isDiscoveredGitBash(shell, discovered), expected);
    assert.equal(cjsLocalShell.isDiscoveredGitBash(shell, discovered), expected);
  }
});


test("renderer Mac modifier detection follows native and navigator platforms", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    for (const [platform, userAgent, expected] of [
      ["darwin", "Darwin", true],
      ["MacIntel", "Macintosh", true],
      ["", "Mozilla/5.0 (Macintosh; Intel Mac OS X)", true],
      ["Win32", "Windows NT 10.0", false],
      ["Linux x86_64", "X11; Linux", false],
      ["Wayland", "Wayland; Linux", false],
      ["Linux armv8l", "Linux; Android 15", false],
      ["", "unknown", false],
    ] as const) {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform, userAgent } });
      assert.equal(isMacPlatform(), expected, platform || userAgent);
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, "navigator", previous);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});
