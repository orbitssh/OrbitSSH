import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { SFTP_TAB_BAR_FRAME_CLASSES, SftpPaneDivider, SftpTabBarSpacer } from "./SftpSplitChrome";

test("SFTP split divider follows the pane seam in both orientations", () => {
  const wide = renderToStaticMarkup(<SftpPaneDivider wide magnified={false} />);
  assert.match(wide, /inset-y-0 left-1\/2 w-px/);
  assert.doesNotMatch(wide, /h-px/);

  const stacked = renderToStaticMarkup(<SftpPaneDivider wide={false} magnified={false} />);
  assert.match(stacked, /inset-x-0 top-1\/2 h-px/);
  assert.doesNotMatch(stacked, /w-px/);
  for (const divider of [wide, stacked]) {
    assert.match(divider, /aria-hidden="true"/);
    assert.match(divider, /pointer-events-none/);
  }
});

test("SFTP hides the split divider while either pane is magnified", () => {
  for (const wide of [false, true]) {
    assert.equal(renderToStaticMarkup(<SftpPaneDivider wide={wide} magnified />), "");
  }
});

test("SFTP pads only an empty side opposite a visible tab bar in a normal wide split", () => {
  for (const wide of [false, true]) {
    for (const magnified of [false, true]) {
      for (const [leftHasTabs, rightHasTabs] of [[false, false], [true, false], [false, true], [true, true]]) {
        const left = leftHasTabs ? "" : renderToStaticMarkup(
          <SftpTabBarSpacer wide={wide} magnified={magnified} otherHasTabs={rightHasTabs} />,
        );
        const right = rightHasTabs ? "" : renderToStaticMarkup(
          <SftpTabBarSpacer wide={wide} magnified={magnified} otherHasTabs={leftHasTabs} />,
        );
        const align = wide && !magnified && leftHasTabs !== rightHasTabs;
        assert.equal(Boolean(left), align && rightHasTabs);
        assert.equal(Boolean(right), align && leftHasTabs);
        if (align) {
          assert.ok((left || right).includes(SFTP_TAB_BAR_FRAME_CLASSES));
          assert.match(left || right, /aria-hidden="true"/);
        }
      }
    }
  }
});
