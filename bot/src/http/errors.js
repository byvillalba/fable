/**
 * An error the HTTP layer knows how to answer: `status` becomes the response
 * code and `message` the JSON error text.
 *
 * Every route throws this instead of writing an error response itself, so a
 * handler stays a plain function and the server sends exactly one response.
 */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
