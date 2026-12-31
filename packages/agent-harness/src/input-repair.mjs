// Schema-guided tool argument repair and concise validation error formatting
// (modeled after OpenCode's tool-input-repair.ts). Tolerates minor model quirks
// such as stringified JSON objects/arrays or scalar numbers/booleans while
// reporting every repair and returning concise actionable validation issues.

export function repairAndValidateToolArgs(rawArgs, schema) {
  let args = rawArgs;
  const repairs = [];
  const issues = [];

  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) {
      args = {};
      repairs.push('coerced empty string args to {}');
    } else if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || trimmed.startsWith('[')) {
      try {
        args = JSON.parse(trimmed);
        repairs.push('parsed stringified JSON tool arguments');
      } catch {
        issues.push('arguments must be a valid JSON object');
        return { ok: false, args: {}, repairs, issues };
      }
    }
  }

  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    if (args === null || args === undefined) {
      args = {};
    } else {
      issues.push('arguments must be an object');
      return { ok: false, args: {}, repairs, issues };
    }
  }

  const next = { ...args };
  const props = schema && typeof schema.properties === 'object' ? schema.properties : {};

  for (const [key, spec] of Object.entries(props)) {
    if (!(key in next) || next[key] === undefined || next[key] === null || !spec || typeof spec !== 'object') continue;
    const val = next[key];
    const expected = spec.type;
    if (expected === 'number' || expected === 'integer') {
      if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) {
        next[key] = expected === 'integer' ? Math.trunc(Number(val)) : Number(val);
        repairs.push(`coerced "${key}" from string to ${expected}`);
      } else if (typeof val !== 'number' || !Number.isFinite(val)) {
        issues.push(`"${key}" expected ${expected}, received ${typeof val}`);
      }
    } else if (expected === 'boolean') {
      if (val === 'true' || val === 'false') {
        next[key] = val === 'true';
        repairs.push(`coerced "${key}" from string to boolean`);
      } else if (typeof val !== 'boolean') {
        issues.push(`"${key}" expected boolean, received ${typeof val}`);
      }
    } else if (expected === 'object') {
      if (typeof val === 'string') {
        try {
          const parsed = JSON.parse(val);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            next[key] = parsed;
            repairs.push(`parsed stringified object for "${key}"`);
          } else {
            issues.push(`"${key}" expected object`);
          }
        } catch {
          issues.push(`"${key}" expected valid JSON object`);
        }
      } else if (typeof val !== 'object' || Array.isArray(val)) {
        issues.push(`"${key}" expected object, received ${Array.isArray(val) ? 'array' : typeof val}`);
      }
    } else if (expected === 'array') {
      if (typeof val === 'string') {
        try {
          const parsed = JSON.parse(val);
          if (Array.isArray(parsed)) {
            next[key] = parsed;
            repairs.push(`parsed stringified array for "${key}"`);
          } else {
            issues.push(`"${key}" expected array`);
          }
        } catch {
          issues.push(`"${key}" expected valid JSON array`);
        }
      } else if (!Array.isArray(val)) {
        issues.push(`"${key}" expected array, received ${typeof val}`);
      }
    } else if (expected === 'string' && typeof val !== 'string') {
      if (typeof val === 'number' || typeof val === 'boolean') {
        next[key] = String(val);
        repairs.push(`coerced "${key}" to string`);
      } else {
        issues.push(`"${key}" expected string, received ${typeof val}`);
      }
    }

    const finalVal = next[key];
    if (Array.isArray(spec.enum) && spec.enum.length && !spec.enum.includes(finalVal)) {
      const sample = spec.enum.slice(0, 8).map(v => JSON.stringify(v)).join(', ');
      issues.push(`"${key}" must be one of: ${sample}${spec.enum.length > 8 ? ', …' : ''}`);
    }
    if ((expected === 'number' || expected === 'integer') && typeof finalVal === 'number' && Number.isFinite(finalVal)) {
      if (typeof spec.minimum === 'number' && finalVal < spec.minimum) {
        issues.push(`"${key}" must be >= ${spec.minimum}, received ${finalVal}`);
      }
      if (typeof spec.maximum === 'number' && finalVal > spec.maximum) {
        issues.push(`"${key}" must be <= ${spec.maximum}, received ${finalVal}`);
      }
    }
  }

  const required = Array.isArray(schema?.required) ? schema.required : [];
  for (const reqKey of required) {
    if (next[reqKey] === undefined || next[reqKey] === null || (typeof next[reqKey] === 'string' && !next[reqKey].trim())) {
      issues.push(`missing required parameter "${reqKey}"`);
    }
  }

  return {
    ok: issues.length === 0,
    args: next,
    repairs,
    issues: issues.slice(0, 5)
  };
}
