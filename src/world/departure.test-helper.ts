import { worldAction } from "./action.js";

export const leaveNothing = worldAction("leave")
  .needs(() => [])
  .execute(() => {});
