import type { SftpFilenameEncoding } from "../../types";

export interface EditorFileVersion {
  /** Exact bytes observed on the connection when the file was opened. */
  sourceHash: string;
  filenameEncoding?: SftpFilenameEncoding;
  sourceIsLocal: boolean;
}

export async function fingerprintEditorBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

export function fingerprintSavedEditorText(content: string, sourceIsLocal: boolean): Promise<string> {
  const normalized = sourceIsLocal ? content : content.replace(/\r\n/g, "\n");
  return fingerprintEditorBytes(new TextEncoder().encode(normalized).buffer);
}

export function assertBoundEditorPane<T extends { id: string; connection?: { id: string; hostId: string } | null }>(
  pane: T | null | undefined,
  expectedConnectionId: string,
  expectedHostId: string,
  expectedTabId?: string,
  expectedHash?: string,
): asserts pane is T & { connection: NonNullable<T["connection"]> } {
  if (!pane?.connection || pane.connection.id !== expectedConnectionId) {
    throw new Error("SFTP connection is no longer available; reopen the file on the intended connection before saving.");
  }
  if (pane.connection.hostId !== expectedHostId || (expectedTabId && pane.id !== expectedTabId)) {
    throw new Error("SFTP connection changed while editing — file not saved to prevent writing to wrong host");
  }
  if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error("File edit version is unavailable; reopen the file before saving.");
  }
}
