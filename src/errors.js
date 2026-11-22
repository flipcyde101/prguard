/**
 * Custom error with an explicit CLI exit code.
 */
export class PrguardError extends Error {
  /**
   * @param {string} message
   * @param {number} [exitCode=1]
   */
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'PrguardError';
    this.exitCode = exitCode;
  }
}
