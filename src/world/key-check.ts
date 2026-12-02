// A stored parentId other than this world's root id means the bytes were minted under another key (#482).
import { worldRefusal } from "./refusals.js";

export function assertMintedUnderThisKey(
  partition: string | undefined,
  parentId: number,
  rootId: number,
): void {
  if (parentId === rootId) return;
  throw worldRefusal(
    "element-id-key-mismatch",
    `Stored partition${partition === undefined ? "" : ` "${partition}"`} was not written under ` +
      `the element id key this world was built with: it hangs from element ${parentId}, and ` +
      `under this key the world's root is element ${rootId}. Pass the key that was stored with ` +
      `this world when it was created. A world stored before world element ids were keyed ` +
      `(#482) cannot be read by this engine at all.`,
  );
}
