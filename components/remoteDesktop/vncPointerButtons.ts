// The RFB mask tracks buttons pressed on this remote canvas. DOM e.buttons
// may include buttons pressed in local chrome; it can only release owned
// buttons, never grant a new remote press.
export function vncPointerButtonBit(button: number): number {
  return button === 0 ? 1 : button === 1 ? 2 : button === 2 ? 4 : 0;
}

export function reconcileVncOwnedButtons(owned: number, domButtons: number): number {
  const domMask = ((domButtons & 1) ? 1 : 0)
    | ((domButtons & 4) ? 2 : 0)
    | ((domButtons & 2) ? 4 : 0);
  return owned & domMask;
}

export function pressVncOwnedButton(owned: number, button: number): number {
  return owned | vncPointerButtonBit(button);
}

export function releaseVncOwnedButton(owned: number, button: number): number {
  return owned & ~vncPointerButtonBit(button);
}
