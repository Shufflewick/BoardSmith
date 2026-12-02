// The engine and the Action Panel share these rules, so the panel refuses in the engine's words before submit.

export function numberRuleErrors(
  name: string,
  value: unknown,
  rules: { min?: number; max?: number; integer?: boolean },
): string[] {
  if (typeof value !== 'number' || Number.isNaN(value)) return [`${name} must be a number`];
  const errors: string[] = [];
  if (rules.min !== undefined && value < rules.min) {
    errors.push(`${name} must be at least ${rules.min}`);
  }
  if (rules.max !== undefined && value > rules.max) {
    errors.push(`${name} must be at most ${rules.max}`);
  }
  if (rules.integer && !Number.isInteger(value)) {
    errors.push(`${name} must be a whole number`);
  }
  return errors;
}
