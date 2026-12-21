// Shared by the authoring schemas and the compiled validators. The structural
// checks for the URL and range fields run before these predicates.
export const TCP_PORT_RANGE_PATTERN = /^(\d{1,5})-(\d{1,5})$/;

export function isValidServicePortRange(value: { range?: string }): boolean {
  if (!value.range) return true;
  const match = TCP_PORT_RANGE_PATTERN.exec(value.range);
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start >= 1 && end <= 65_535 && start <= end;
}

export function isHttpUrl(value: string): boolean {
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}
