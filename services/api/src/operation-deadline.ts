export class OperationDeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`operation exceeded its ${timeoutMs} millisecond deadline`);
    this.name = "OperationDeadlineExceededError";
  }
}

export async function withOperationDeadline<T>(
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new OperationDeadlineExceededError(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      deadline,
    ]);
  } catch (error) {
    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
