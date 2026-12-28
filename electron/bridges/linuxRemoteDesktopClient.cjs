"use strict";

const path = require("node:path");
const {X_OK} = require("node:fs").constants;

// A Linux desktop's generic MIME/URI handler may be a text editor, file
// manager, or nothing at all. Only use recognized remote desktop clients.
function findLinuxExecutable(names, env, fs) {
  const dirs = [...new Set([
    ...String(env.PATH || "").split(":"), "/usr/local/bin", "/usr/bin", "/bin",
    ...(path.posix.isAbsolute(env.HOME || "") ? [path.posix.join(env.HOME,".local/bin")] : []),
  ].filter(dir => path.posix.isAbsolute(dir)))];
  for (const name of names) {
    for (const dir of dirs) {
      const candidate=path.posix.join(dir,name);
      try {
        const st=fs.statSync(candidate);
        if (st.isFile() && (st.mode & 0o111) !== 0) {
          fs.accessSync(candidate,X_OK);
          return candidate;
        }
      } catch { /* unavailable */ }
    }
  }
  return null;
}

// FreeRDP versions have accepted CLI directives inside .rdp files. These
// files may originate on a JumpServer or from an import. Only pass the
// documented property grammar and this application's known RDP properties
// to Linux external clients. Do not silently discard an unsupported option.
const RDP_STRING_KEYS = new Set(["full address","username","domain","loadbalanceinfo",
  "alternate shell","shell working directory","remoteapplicationprogram"]);
const RDP_INTEGER_KEYS = new Set(["server port","prompt for credentials","use redirection server name",
  "screen mode id","desktopwidth","desktopheight","session bpp","dynamic resolution","smart sizing",
  "redirectclipboard","audiomode","enablecredsspsupport","authentication level","remoteapplicationmode"]);

function canLaunchLinuxRdpContent(content) {
  if (typeof content !== "string" || !content || content.length > 64 * 1024) return false;
  const seen=new Set();
  for (const row of content.replace(/^\uFEFF/,"").split(/\r?\n/)) {
    if (!row) continue;
    const match=/^([a-z0-9][a-z0-9 ]{0,80}):([si]):([^\r\n\x00-\x1f\x7f]*)$/i.exec(row);
    if (!match) return false;
    const [,rawKey,type,value]=match;
    const key=rawKey.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    if (type.toLowerCase()==="s") {
      if (!RDP_STRING_KEYS.has(key)) return false;
    } else {
      if (!RDP_INTEGER_KEYS.has(key) || !/^\d{1,6}$/.test(value)) return false;
      // Do not hand external software a request to bypass certificate checks.
      if (key==="authentication level" && Number(value)<2) return false;
    }
  }
  return seen.has("full address");
}

function resolveLinuxRemoteDesktopCommand({protocol,rdpPath,host,port,username,vncUrl,clipboardSync,env={},fs}) {
  const x11=Boolean(env.DISPLAY);
  const wayland=Boolean(env.WAYLAND_DISPLAY);
  if (!x11 && !wayland) return null;
  const find=(...names)=>findLinuxExecutable(names,env,fs);
  const safeEnv={...env};
  // External apps prompt for their own credentials. Do not inherit a password
  // for an unrelated connection or a password-producing FreeRDP helper.
  delete safeEnv.VNC_PASSWORD;
  delete safeEnv.VNC_USERNAME;
  delete safeEnv.FREERDP_ASKPASS;
  const remmina=find("remmina");
  if (remmina && (protocol==="rdp" || clipboardSync!==false)) {
    // Remmina may forward to an existing single-instance process. Keep the
    // tunnel managed by OrbitSSH; its launcher exit doesn't end the session.
    return { command:remmina,args:["-c",protocol==="rdp"?rdpPath:vncUrl],tracksSession:false,env:safeEnv };
  }
  if (protocol==="rdp") {
    const sdl=find("sdl3-freerdp3","sdl-freerdp3","sdl-freerdp","sdl3-freerdp","sdl2-freerdp");
    const wl=wayland?find("wlfreerdp3","wlfreerdp"):null;
    const x=x11?find("xfreerdp3","xfreerdp"):null;
    const client=wl||x||sdl;
    if (!client) return null;
    // CLI-only FreeRDP builds prompt on stdin; a detached GUI process has no
    // terminal. Use recognized terminal emulators with an argv boundary and
    // keep the user's password out of our arguments and environment.
    const gnome=find("gnome-terminal");
    if (gnome) return {command:gnome,args:["--wait","--",client,rdpPath],tracksSession:true,env:safeEnv};
    const konsole=find("konsole");
    if (konsole) return {command:konsole,args:["--nofork","-e",client,rdpPath],tracksSession:true,env:safeEnv};
    const xterm=x11?find("xterm"):null;
    if (xterm) return {command:xterm,args:["-e",client,rdpPath],tracksSession:true,env:safeEnv};
    return null;
  }
  if (protocol==="vnc") {
    // TigerVNC's documented host::port form distinguishes an actual port
    // from a display number. Prefer binaries with the TigerVNC-specific name
    // instead of guessing which unrelated program owns generic `vncviewer`.
    const viewer=x11?find("xtigervncviewer","tigervncviewer"):null;
    if (viewer) {
      const displayHost=host.includes(":")?`[${host}]`:host;
      if (username) safeEnv.VNC_USERNAME=username;
      const args=clipboardSync===false?["-AcceptClipboard=0","-SendClipboard=0"]:[];
      return {command:viewer,args:[...args,`${displayHost}::${port}`],tracksSession:true,env:safeEnv};
    }
    const remoteViewer=!username && clipboardSync!==false?find("remote-viewer"):null;
    if (remoteViewer) return {command:remoteViewer,args:[vncUrl],tracksSession:true,env:safeEnv};
  }
  return null;
}

module.exports={canLaunchLinuxRdpContent,findLinuxExecutable,resolveLinuxRemoteDesktopCommand};
