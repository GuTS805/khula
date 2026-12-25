// The public testnet server sometimes answers "queue full; retry later". It
// has not looked at the request then, so asking again is always safe.
const QUEUE_FULL = -32004;

export async function whenBusyRetry(request, { attempts = 6, waitMs = 700 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await request();
      // The same answer for a submitted transaction, in its own words.
      if (answer?.status !== "TRY_AGAIN_LATER" || attempt === attempts) return answer;
    } catch (error) {
      if (error?.code !== QUEUE_FULL || attempt === attempts) throw error;
    }
    await new Promise((done) => setTimeout(done, waitMs * attempt));
  }
}
