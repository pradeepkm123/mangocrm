import { ApiError } from '../../utils/errors.js';

/**
 * A refusal shaped like a request-validation failure (422, `details.fieldErrors.<field>`), for a rule that can only be checked once
 * the records have been read (who the new holder is, what a note says): the screen shows it beside the field like any other.
 */
export const unprocessable = (field, message) => new ApiError(422, 'VALIDATION_ERROR', message, { formErrors: [], fieldErrors: { [field]: [message] } });
