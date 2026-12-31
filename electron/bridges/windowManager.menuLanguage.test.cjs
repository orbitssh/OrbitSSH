"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildAppMenu, setPluginApplicationMenuProvider } = require("./windowManager.cjs");

test("Spanish native app menus use Spanish labels for es and es-MX", () => {
  const menu = { buildFromTemplate: (template) => template };
  const app = { name: "OrbitSSH" };
  setPluginApplicationMenuProvider(() => [{ id: "demo", label: "demo" }]);
  try {
    for (const language of ["es", "es-MX"]) {
      const template = buildAppMenu(menu, app, true, language);
      assert.deepEqual(template.map((item) => item.label), ["OrbitSSH", "Editar", "Ver", "Complementos", "Ventana"]);
      assert.ok(template[2].submenu.some((item) => item.label === "Recargar"));
      assert.ok(template[4].submenu.some((item) => item.label === "Cerrar ventana"));
    }
  } finally {
    setPluginApplicationMenuProvider(null);
  }
});
