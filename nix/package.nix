{
  appimageTools,
  fetchurl,
  lib,
  openssh,
  release ? import ./release.nix,
  stdenv,
  writeShellScriptBin,
}:

let
  pname = "orbitssh";
  inherit (release) sources version;

  source =
    sources.${stdenv.hostPlatform.system}
      or (throw "No verified OrbitSSH AppImage is published for this platform yet. Use an official OrbitSSH release when available.");

  src = fetchurl {
    url = "https://github.com/orbitssh/OrbitSSH/releases/download/v${version}/OrbitSSH-${version}-linux-${source.appImageArch}.AppImage";
    inherit (source) hash;
  };

  appimageContents = appimageTools.extractType2 {
    inherit pname version src;
  };

  # home-manager's ~/.ssh/config is a root-owned symlink into the nix store.
  # Unprivileged bwrap (wrapType2 / buildFHSEnv) maps only the caller uid, so
  # that file appears as overflowuid 65534 and OpenSSH refuses the default
  # user config with "Bad owner or permissions". A -F path skips that check.
  # The wrapper is injected via extraPkgs so it lands on the FHS /usr/bin,
  # which buildFHSEnv prepends ahead of any bind-mounted host profile PATH.
  sshWrapped = writeShellScriptBin "ssh" ''
    real_ssh="${openssh}/bin/ssh"
    config="''${HOME}/.ssh/config"
    fail() { echo "OrbitSSH Nix SSH config: $*" >&2; exit 1; }
    if [ -e "$config" ]; then
      owner="$(stat -c %u -L -- "$config" 2>/dev/null || true)"
      me="$(id -u)"
      # The bwrap user namespace maps a root-owned immutable Nix store file
      # to the kernel overflow uid. Do not bypass OpenSSH's owner checks for
      # arbitrary other-user files or files outside the store.
      if [ "$owner" = 65534 ] && [ "$owner" != "$me" ]; then
        target="$(readlink -f -- "$config")" || fail "cannot resolve ~/.ssh/config"
        case "$target" in
          /nix/store/*) ;;
          *) fail "refusing a config outside the Nix store with unmapped ownership" ;;
        esac
        [ -f "$target" ] || fail "resolved SSH config is not a regular file"
        [ "$(stat -c %u -- "$target" 2>/dev/null)" = 65534 ] || fail "resolved SSH config ownership changed"
        mode="$(stat -c %a -- "$target" 2>/dev/null)" || fail "cannot check SSH config permissions"
        case "$mode" in "") fail "invalid SSH config permissions" ;; *[!0-7]*) fail "invalid SSH config permissions" ;; esac
        (( (8#$mode & 0022) == 0 )) || fail "SSH config is writable by group or others"

        umask 077
        cache="''${XDG_CACHE_HOME:-$HOME/.cache}/orbitssh"
        snap="$cache/ssh_config"
        [ ! -L "$cache" ] || fail "refusing a symlink at the private cache directory"
        mkdir -p -m 700 -- "$cache" || fail "cannot create the private cache"
        [ ! -L "$cache" ] && [ -d "$cache" ] &&
          [ "$(stat -c %u -- "$cache" 2>/dev/null)" = "$me" ] ||
          fail "private cache is not owned by the current user"
        chmod 700 -- "$cache" || fail "cannot secure the private cache"
        # Always refresh: Nix store mtimes are frozen. A failed copy must not
        # silently run OpenSSH with the previous generation's cached config.
        snap_tmp="$(mktemp -- "$cache/.ssh_config.XXXXXXXX")" || fail "cannot stage config"
        trap 'rm -f -- "$snap_tmp"' EXIT
        cat -- "$target" > "$snap_tmp" || fail "cannot read Nix store config"
        chmod 600 -- "$snap_tmp" || fail "cannot secure staged config"
        mv -fT -- "$snap_tmp" "$snap" || fail "cannot publish staged config"
        trap - EXIT
        exec "$real_ssh" -F "$snap" "$@"
      fi
    fi
    exec "$real_ssh" "$@"
  '';
in
appimageTools.wrapType2 {
  inherit pname version src;

  extraPkgs = pkgs: [ sshWrapped ];

  extraInstallCommands = ''
    # The filename is the Electron desktop/portal identity, not the executable
    # name. Copy exactly one matching entry from the verified AppImage.
    desktopSource="$(find ${appimageContents} -maxdepth 3 -name 'com.orbitssh.desktop.desktop' -print -quit)"
    if [ -z "$desktopSource" ]; then
      echo "The OrbitSSH AppImage does not contain the expected desktop identity" >&2
      exit 1
    fi
    desktopFile="$out/share/applications/com.orbitssh.desktop.desktop"
    install -Dm444 "$desktopSource" "$desktopFile"
    substituteInPlace "$desktopFile" \
      --replace "Exec=AppRun" "Exec=orbitssh" \
      --replace "Exec=OrbitSSH" "Exec=orbitssh"

    if [ -d "${appimageContents}/usr/share/icons" ]; then
      mkdir -p "$out/share"
      cp -r "${appimageContents}/usr/share/icons" "$out/share/"
    fi
  '';

  meta = {
    description = "Modern SSH client and terminal manager";
    homepage = "https://github.com/orbitssh/OrbitSSH";
    license = lib.licenses.gpl3Plus;
    mainProgram = "orbitssh";
    platforms = builtins.attrNames sources;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
