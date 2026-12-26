/** One quiet timeout, one notice after two; a successful poll starts a new streak. */
export class PollTimeoutNotice {
  private failures = 0;
  private shown = false;
  success() { this.failures = 0; this.shown = false; }
  failure(error: unknown, say: (message: string) => void) {
    if ((error as {code?:string})?.code !== 'TIMEOUT') { this.failures = 0; return false; }
    if (++this.failures >= 2 && !this.shown) { this.shown = true; say('网有点慢，正在重试'); }
    return true;
  }
}
