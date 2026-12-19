'use strict';

class BoardQueryError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'BoardQueryError';
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return {
      error: {
        name: this.name,
        code: this.code,
        message: this.message,
        details: this.details,
      },
    };
  }
}

const ERROR_CODES = Object.freeze({
  MISSING_FILE: 'MISSING_FILE',
  INVALID_JSON: 'INVALID_JSON',
  INVALID_DATA: 'INVALID_DATA',
  INVALID_QUERY: 'INVALID_QUERY',
  DUPLICATE_DESIGNATOR: 'DUPLICATE_DESIGNATOR',
  DUPLICATE_PAD: 'DUPLICATE_PAD',
  UNKNOWN_DESIGNATOR: 'UNKNOWN_DESIGNATOR',
  UNKNOWN_PAD: 'UNKNOWN_PAD',
  UNKNOWN_NET: 'UNKNOWN_NET',
});

module.exports = {
  BoardQueryError,
  ERROR_CODES,
};
