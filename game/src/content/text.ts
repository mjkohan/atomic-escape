import data from './text.json';

/** All in-game text, loaded from text.json. Edit the JSON, not this file. */
export const TEXT = data;

/** Replace {name} placeholders in a text.json string. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}
