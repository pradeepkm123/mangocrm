/**
 * What an employee code may look like, one rule for every route that sets one (the HR directory's validator and the
 * payroll screen, through employee-code.js): it starts with a letter or a digit and goes on with letters, digits,
 * spaces and . _ / - , up to 30 characters. Nothing else: a code is printed on letters, handover forms and payslip file
 * names, and a lookalike of another person's code (a zero-width space, a non-breaking space, a letter from another
 * script) would slip past the check that a code is one person's. Kept free of imports so a validator can use it.
 */
export const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$/;
export const CODE_MESSAGE = 'An employee code uses letters, digits and . _ / - (up to 30)';
