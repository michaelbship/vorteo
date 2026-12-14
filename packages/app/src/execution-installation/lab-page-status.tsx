// Native clients do not load the coordinator's web document.
export function labPageDescription(): string | undefined {
  return undefined;
}

export function LabPageStatus(_props: { ready: boolean }) {
  return null;
}
