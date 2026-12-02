// Mounts React Bits' Folder (unchanged source in ./Folder.jsx) into plain DOM nodes,
// so the vanilla app can use it: mountFolder(el, props) -> { update(props), unmount() }.
// Folder: Copyright (c) 2026 David Haz — MIT + Commons Clause (https://reactbits.dev/components/folder)
import React from "react";
import { createRoot } from "react-dom/client";
import Folder from "./Folder.jsx";

export function mountFolder(el, props) {
  const root = createRoot(el);
  let current = props;
  const paint = () => root.render(<Folder {...current} />);
  paint();
  return {
    update(next) { current = { ...current, ...next }; paint(); },
    unmount() { root.unmount(); },
  };
}
