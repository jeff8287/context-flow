"use strict";

let loaded = null;

exports.activate = async function activate(context) {
  const vscode = require("vscode");
  loaded = await import("./lib/extension.mjs");
  return loaded.activateExtension(vscode, context);
};

exports.deactivate = function deactivate() {
  return loaded?.deactivateExtension?.();
};
