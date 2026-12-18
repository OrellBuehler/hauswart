export type CloseState = { pending: boolean; dirty: boolean; asking: boolean };

/**
 * What a request to close a form dialog (Escape, a click outside, the back gesture, Cancel) does:
 * nothing while the action runs, close at once when nothing is typed, otherwise ask whether to discard,
 * and a second request while asked goes back to the form.
 */
export function closeRequest({
  pending,
  dirty,
  asking,
}: CloseState): "ignore" | "close" | "ask" | "keep" {
  if (pending) return "ignore";
  if (!dirty) return "close";
  return asking ? "keep" : "ask";
}
