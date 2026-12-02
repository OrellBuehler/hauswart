import type { Object3D } from "three";

/** The longest node name the server keeps; longer ones are cut to this many code points. */
export const MAX_NODE_NAME_LENGTH = 200;

/** A name as the server stores it: cut by code point. */
export function cutName(name: string): string {
  const points = Array.from(name);
  return points.length > MAX_NODE_NAME_LENGTH
    ? points.slice(0, MAX_NODE_NAME_LENGTH).join("")
    : name;
}

/**
 * The name a node has in the file. three.js sanitizes `name` (spaces become underscores, `.:/[]` are dropped, a
 * second node of the same name gets a suffix); `sanitizeScene` (`load-model.ts`) puts the node's name from the glTF
 * JSON in `userData.name`, the only thing left in `userData`. null for a node without a name or without text in it.
 */
export function nodeName(object: Object3D): string | null {
  const name: unknown = object.userData?.name;
  if (typeof name !== "string" || name.trim() === "") return null;
  return cutName(name);
}
