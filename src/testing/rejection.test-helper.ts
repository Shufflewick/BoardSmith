export async function rejectionMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw new Error(`Expected a rejection with an Error, got ${typeof error}: ${String(error)}`);
  }
  throw new Error('Expected the promise to reject, but it resolved.');
}
